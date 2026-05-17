const express  = require('express');
const { body, param, query: qv, validationResult } = require('express-validator');
const { query, withTransaction, paginate, auditLog } = require('../db/pool');
const { authenticate, authorize, scopeDomiciliataire } = require('../middleware/auth');

const router = express.Router();
router.use(authenticate, scopeDomiciliataire);

// ─── GET /societes ─────────────────────────────────────────────
router.get('/', [
  qv('page').optional().isInt({ min: 1 }),
  qv('limit').optional().isInt({ min: 1, max: 100 }),
  qv('statut').optional().isIn(['en_formation','actif','suspendu','expire','resilie']),
  qv('domiciliataire_id').optional().isUUID(),
  qv('search').optional().isString().trim(),
], async (req, res) => {
  const { limit, offset, page } = paginate(req.query.page, req.query.limit);
  const { statut, domiciliataire_id, search } = req.query;

  let conditions = [];
  let params = [];
  let i = 1;

  // Scope domiciliataire
  if (req.domiciliataire_ids) {
    conditions.push(`s.domiciliataire_id = ANY($${i++})`);
    params.push(req.domiciliataire_ids);
  }
  if (statut) { conditions.push(`s.statut = $${i++}`); params.push(statut); }
  if (domiciliataire_id) { conditions.push(`s.domiciliataire_id = $${i++}`); params.push(domiciliataire_id); }
  if (search) {
    conditions.push(`(s.nom ILIKE $${i} OR s.ice ILIKE $${i})`);
    params.push(`%${search}%`); i++;
  }

  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

  const { rows } = await query(`
    SELECT
      s.*,
      d.nom AS domiciliataire_nom,
      c.reference AS contrat_ref,
      c.date_fin  AS contrat_fin,
      c.statut    AS contrat_statut,
      COUNT(*) OVER() AS total_count,
      (SELECT COUNT(*) FROM documents_dossier dd WHERE dd.societe_id = s.id AND dd.statut = 'manquant') AS docs_manquants
    FROM societes s
    LEFT JOIN domiciliataires d ON s.domiciliataire_id = d.id
    LEFT JOIN contrats c ON c.societe_id = s.id AND c.statut = 'actif'
    ${where}
    ORDER BY s.created_at DESC
    LIMIT $${i++} OFFSET $${i++}
  `, [...params, limit, offset]);

  const total = rows[0]?.total_count || 0;
  res.json({
    data: rows.map(r => { const { total_count, ...rest } = r; return rest; }),
    pagination: { page, limit, total: parseInt(total), pages: Math.ceil(total / limit) }
  });
});

// ─── GET /societes/:id ────────────────────────────────────────
router.get('/:id', param('id').isUUID(), async (req, res) => {
  const { rows: societes } = await query(`
    SELECT s.*, d.nom AS domiciliataire_nom, d.adresse AS domiciliataire_adresse
    FROM societes s
    LEFT JOIN domiciliataires d ON s.domiciliataire_id = d.id
    WHERE s.id = $1
  `, [req.params.id]);

  if (!societes.length) return res.status(404).json({ error: 'Société introuvable' });

  const societe = societes[0];

  const [representants, contrats, documents, courriers, factures] = await Promise.all([
    query('SELECT * FROM representants WHERE societe_id = $1 ORDER BY qualite', [req.params.id]),
    query('SELECT * FROM contrats WHERE societe_id = $1 ORDER BY date_debut DESC', [req.params.id]),
    query('SELECT * FROM documents_dossier WHERE societe_id = $1 ORDER BY type_document', [req.params.id]),
    query('SELECT * FROM courriers WHERE societe_id = $1 ORDER BY date_reception DESC LIMIT 10', [req.params.id]),
    query('SELECT * FROM factures WHERE societe_id = $1 ORDER BY date_emission DESC LIMIT 10', [req.params.id]),
  ]);

  res.json({
    ...societe,
    representants: representants.rows,
    contrats: contrats.rows,
    documents: documents.rows,
    courriers: courriers.rows,
    factures: factures.rows,
  });
});

// ─── POST /societes ───────────────────────────────────────────
router.post('/', [
  body('domiciliataire_id').isUUID(),
  body('nom').notEmpty().trim().isLength({ max: 255 }),
  body('forme_juridique').isIn(['SARL','SARL_AU','SA','SNC','SCS','GIE','Auto_entrepreneur']),
  body('adresse_siege').notEmpty(),
  body('representants').isArray({ min: 1 }),
  body('representants.*.nom').notEmpty(),
  body('representants.*.prenom').notEmpty(),
  body('representants.*.num_piece').notEmpty(),
  body('representants.*.qualite').notEmpty(),
], async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array() });

  const { representants: reps, ...societeData } = req.body;

  try {
    const result = await withTransaction(async (client) => {
      // Créer la société
      const { rows: [societe] } = await client.query(`
        INSERT INTO societes(domiciliataire_id, nom, forme_juridique, ice, rc, capital,
          objet_social, adresse_siege, adresse_reexpedition, email_contact, tel_contact)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
        RETURNING *
      `, [
        societeData.domiciliataire_id, societeData.nom, societeData.forme_juridique,
        societeData.ice || null, societeData.rc || null, societeData.capital || null,
        societeData.objet_social || null, societeData.adresse_siege,
        societeData.adresse_reexpedition || null,
        societeData.email_contact || null, societeData.tel_contact || null
      ]);

      // Créer les représentants
      for (const rep of reps) {
        await client.query(`
          INSERT INTO representants(societe_id, nom, prenom, nationalite, type_piece,
            num_piece, date_exp_piece, email, tel, qualite)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
        `, [
          societe.id, rep.nom, rep.prenom, rep.nationalite || 'Marocaine',
          rep.type_piece || 'CIN', rep.num_piece, rep.date_exp_piece || null,
          rep.email || null, rep.tel || null, rep.qualite || 'Gérant'
        ]);
      }

      // Créer le dossier documentaire requis
      const docsRequis = [
        'piece_identite_gerant', 'statuts', 'specimen_cheque',
        'adresse_gerant', 'inscription_rc'
      ];
      for (const doc of docsRequis) {
        await client.query(
          'INSERT INTO documents_dossier(societe_id, type_document) VALUES($1,$2)',
          [societe.id, doc]
        );
      }
      // Pièces supplémentaires pour cogérants
      if (reps.length > 1) {
        await client.query(
          'INSERT INTO documents_dossier(societe_id, type_document) VALUES($1,$2)',
          [societe.id, 'piece_identite_cogerant']
        );
      }

      return societe;
    });

    await auditLog(req.user.id, 'CREATE_SOCIETE', 'societes', result.id, null, result);
    res.status(201).json(result);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erreur lors de la création de la société' });
  }
});

// ─── PATCH /societes/:id ──────────────────────────────────────
router.patch('/:id', [
  param('id').isUUID(),
  body('statut').optional().isIn(['en_formation','actif','suspendu','expire','resilie']),
], async (req, res) => {
  const allowed = ['nom','statut','ice','rc','objet_social','adresse_reexpedition','email_contact','tel_contact'];
  const updates = Object.fromEntries(Object.entries(req.body).filter(([k]) => allowed.includes(k)));

  if (!Object.keys(updates).length) return res.status(400).json({ error: 'Aucun champ valide à mettre à jour' });

  const sets = Object.keys(updates).map((k, i) => `${k} = $${i + 2}`).join(', ');
  const values = Object.values(updates);

  const { rows: [old] } = await query('SELECT * FROM societes WHERE id = $1', [req.params.id]);
  if (!old) return res.status(404).json({ error: 'Société introuvable' });

  const { rows: [updated] } = await query(
    `UPDATE societes SET ${sets} WHERE id = $1 RETURNING *`,
    [req.params.id, ...values]
  );

  await auditLog(req.user.id, 'UPDATE_SOCIETE', 'societes', req.params.id, old, updated);
  res.json(updated);
});

// ─── DELETE /societes/:id ─────────────────────────────────────
router.delete('/:id',
  authorize('superadmin', 'admin_domiciliataire'),
  param('id').isUUID(),
  async (req, res) => {
    const { rows } = await query('SELECT * FROM societes WHERE id = $1', [req.params.id]);
    if (!rows.length) return res.status(404).json({ error: 'Société introuvable' });

    // Vérifier qu'il n'y a pas de contrat actif
    const { rows: contrats } = await query(
      "SELECT id FROM contrats WHERE societe_id = $1 AND statut IN ('actif','signe')",
      [req.params.id]
    );
    if (contrats.length) return res.status(409).json({ error: 'Impossible de supprimer : contrats actifs existants' });

    await query('DELETE FROM societes WHERE id = $1', [req.params.id]);
    await auditLog(req.user.id, 'DELETE_SOCIETE', 'societes', req.params.id, rows[0], null);
    res.json({ message: 'Société supprimée avec succès' });
  }
);

module.exports = router;
