// ─── CONTRATS ─────────────────────────────────────────────────
const express = require('express');
const { body, param, query: qv, validationResult } = require('express-validator');
const { query, withTransaction, paginate, auditLog } = require('../db/pool');
const { authenticate, authorize, scopeDomiciliataire } = require('../middleware/auth');

// ─── ROUTER CONTRATS ──────────────────────────────────────────
const contratsRouter = express.Router();
contratsRouter.use(authenticate, scopeDomiciliataire);

contratsRouter.get('/', async (req, res) => {
  const { limit, offset, page } = paginate(req.query.page, req.query.limit);
  const { statut } = req.query;
  const params = [];
  let i = 1;
  let where = 'WHERE 1=1';
  if (req.domiciliataire_ids) { where += ` AND c.domiciliataire_id = ANY($${i++})`; params.push(req.domiciliataire_ids); }
  if (statut) { where += ` AND c.statut = $${i++}`; params.push(statut); }

  const { rows } = await query(`
    SELECT c.*, s.nom AS societe_nom, s.ice AS societe_ice, s.forme_juridique,
           d.nom AS domiciliataire_nom, COUNT(*) OVER() AS total_count
    FROM contrats c
    JOIN societes s ON c.societe_id = s.id
    JOIN domiciliataires d ON c.domiciliataire_id = d.id
    ${where}
    ORDER BY c.date_debut DESC
    LIMIT $${i++} OFFSET $${i++}
  `, [...params, limit, offset]);

  const total = rows[0]?.total_count || 0;
  res.json({ data: rows.map(({ total_count, ...r }) => r), pagination: { page, limit, total: parseInt(total) } });
});

contratsRouter.post('/', [
  body('societe_id').isUUID(),
  body('domiciliataire_id').isUUID(),
  body('date_debut').isDate(),
  body('duree_mois').isInt({ min: 1, max: 24 }),
  body('honoraires_ht').isFloat({ min: 0 }),
  body('freq_facturation').isIn(['mensuelle','trimestrielle','semestrielle','annuelle']),
], async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array() });

  const { societe_id, domiciliataire_id, date_debut, duree_mois, honoraires_ht, freq_facturation, tva_pct = 20 } = req.body;

  // Calcul date de fin
  const debut = new Date(date_debut);
  const fin = new Date(debut);
  fin.setMonth(fin.getMonth() + parseInt(duree_mois));

  // Générer référence unique
  const year = debut.getFullYear();
  const { rows: [seq] } = await query("SELECT nextval('contrat_seq') AS n");
  const reference = `CONT-${year}-${String(seq.n).padStart(4, '0')}`;

  const { rows: [contrat] } = await query(`
    INSERT INTO contrats(reference, societe_id, domiciliataire_id, date_debut, date_fin,
      duree_mois, honoraires_ht, tva_pct, freq_facturation, statut)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'brouillon')
    RETURNING *
  `, [reference, societe_id, domiciliataire_id, date_debut, fin.toISOString().split('T')[0],
      duree_mois, honoraires_ht, tva_pct, freq_facturation]);

  await auditLog(req.user.id, 'CREATE_CONTRAT', 'contrats', contrat.id, null, contrat);
  res.status(201).json(contrat);
});

contratsRouter.patch('/:id/signer', param('id').isUUID(), async (req, res) => {
  const { date_signature, signe_par_domiciliataire, signe_par_domicilie } = req.body;
  const { rows: [c] } = await query(
    `UPDATE contrats SET statut='signe', date_signature=$2, signe_par_domiciliataire=$3,
     signe_par_domicilie=$4 WHERE id=$1 AND statut='brouillon' RETURNING *`,
    [req.params.id, date_signature || new Date(), signe_par_domiciliataire, signe_par_domicilie]
  );
  if (!c) return res.status(404).json({ error: 'Contrat introuvable ou déjà signé' });
  res.json(c);
});

contratsRouter.patch('/:id/activer', param('id').isUUID(), async (req, res) => {
  const { date_legalisation, num_legalisation } = req.body;
  const { rows: [c] } = await query(
    `UPDATE contrats SET statut='actif', date_legalisation=$2, num_legalisation=$3
     WHERE id=$1 AND statut='signe' RETURNING *`,
    [req.params.id, date_legalisation || new Date(), num_legalisation]
  );
  if (!c) return res.status(404).json({ error: 'Contrat introuvable ou non signé' });

  // Activer la société liée
  await query("UPDATE societes SET statut='actif' WHERE id=$1", [c.societe_id]);
  res.json(c);
});

contratsRouter.patch('/:id/resilier', authenticate, authorize('superadmin', 'admin_domiciliataire'), async (req, res) => {
  const { rows: [c] } = await query(
    `UPDATE contrats SET statut='resilie' WHERE id=$1 AND statut='actif' RETURNING *`,
    [req.params.id]
  );
  if (!c) return res.status(404).json({ error: 'Contrat introuvable ou non actif' });
  await query("UPDATE societes SET statut='resilie' WHERE id=$1", [c.societe_id]);
  res.json(c);
});

// ─── ROUTER COURRIERS ─────────────────────────────────────────
const courriersRouter = express.Router();
courriersRouter.use(authenticate, scopeDomiciliataire);

courriersRouter.get('/', async (req, res) => {
  const { limit, offset, page } = paginate(req.query.page, req.query.limit);
  const { statut, type_courrier } = req.query;
  const params = [];
  let where = 'WHERE 1=1';
  let i = 1;
  if (req.domiciliataire_ids) { where += ` AND c.domiciliataire_id = ANY($${i++})`; params.push(req.domiciliataire_ids); }
  if (statut) { where += ` AND c.statut = $${i++}`; params.push(statut); }
  if (type_courrier) { where += ` AND c.type_courrier = $${i++}`; params.push(type_courrier); }

  const { rows } = await query(`
    SELECT c.*, s.nom AS societe_nom, d.nom AS domiciliataire_nom,
           COUNT(*) OVER() AS total_count
    FROM courriers c
    JOIN societes s ON c.societe_id = s.id
    JOIN domiciliataires d ON c.domiciliataire_id = d.id
    ${where}
    ORDER BY
      CASE c.statut WHEN 'recu' THEN 1 WHEN 'notifie' THEN 2 ELSE 3 END,
      c.date_reception DESC
    LIMIT $${i++} OFFSET $${i++}
  `, [...params, limit, offset]);

  const total = rows[0]?.total_count || 0;
  res.json({ data: rows.map(({ total_count, ...r }) => r), pagination: { page, limit, total: parseInt(total) } });
});

courriersRouter.post('/', [
  body('societe_id').isUUID(),
  body('domiciliataire_id').isUUID(),
  body('type_courrier').isIn(['normal','recommande','chronopost','mandat','administratif','judiciaire']),
  body('date_reception').optional().isDate(),
], async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array() });

  const { rows: [c] } = await query(`
    INSERT INTO courriers(societe_id, domiciliataire_id, type_courrier, expediteur,
      num_recommande, date_reception, notes)
    VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *
  `, [req.body.societe_id, req.body.domiciliataire_id, req.body.type_courrier,
      req.body.expediteur || null, req.body.num_recommande || null,
      req.body.date_reception || new Date(), req.body.notes || null]);

  res.status(201).json(c);
});

courriersRouter.patch('/:id/notifier', param('id').isUUID(), async (req, res) => {
  const { rows: [c] } = await query(
    `UPDATE courriers SET statut='notifie', date_notification=NOW(), notifie_par=$2
     WHERE id=$1 AND statut='recu' RETURNING *`,
    [req.params.id, req.user.id]
  );
  if (!c) return res.status(404).json({ error: 'Courrier introuvable ou déjà notifié' });
  res.json(c);
});

courriersRouter.patch('/:id/reexpedier', param('id').isUUID(), async (req, res) => {
  const { frais_reexpedition } = req.body;
  const { rows: [c] } = await query(
    `UPDATE courriers SET statut='reexpédie', date_reexpedition=NOW(),
     reexpédie_par=$2, frais_reexpedition=$3
     WHERE id=$1 AND statut='notifie' RETURNING *`,
    [req.params.id, req.user.id, frais_reexpedition || null]
  );
  if (!c) return res.status(404).json({ error: 'Courrier introuvable ou non notifié' });
  res.json(c);
});

// ─── ROUTER FACTURES ──────────────────────────────────────────
const facturesRouter = express.Router();
facturesRouter.use(authenticate, scopeDomiciliataire);

facturesRouter.get('/', async (req, res) => {
  const { limit, offset, page } = paginate(req.query.page, req.query.limit);
  const { statut } = req.query;
  const params = [];
  let where = 'WHERE 1=1';
  let i = 1;
  if (req.domiciliataire_ids) { where += ` AND f.domiciliataire_id = ANY($${i++})`; params.push(req.domiciliataire_ids); }
  if (statut) { where += ` AND f.statut = $${i++}`; params.push(statut); }

  const { rows } = await query(`
    SELECT f.*, s.nom AS societe_nom, d.nom AS domiciliataire_nom,
           COUNT(*) OVER() AS total_count
    FROM factures f
    JOIN societes s ON f.societe_id = s.id
    JOIN domiciliataires d ON f.domiciliataire_id = d.id
    ${where}
    ORDER BY f.date_emission DESC
    LIMIT $${i++} OFFSET $${i++}
  `, [...params, limit, offset]);

  const total = rows[0]?.total_count || 0;
  res.json({ data: rows.map(({ total_count, ...r }) => r), pagination: { page, limit, total: parseInt(total) } });
});

facturesRouter.post('/', [
  body('contrat_id').isUUID(),
  body('societe_id').isUUID(),
  body('domiciliataire_id').isUUID(),
  body('montant_ht').isFloat({ min: 0 }),
  body('periode_debut').isDate(),
  body('periode_fin').isDate(),
], async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array() });

  const year = new Date().getFullYear();
  const { rows: [seq] } = await query("SELECT nextval('facture_seq') AS n");
  const numero = `FAC-${year}-${String(seq.n).padStart(4, '0')}`;

  const echeance = new Date();
  echeance.setDate(echeance.getDate() + 30);

  const { rows: [f] } = await query(`
    INSERT INTO factures(numero, contrat_id, societe_id, domiciliataire_id, montant_ht,
      tva_pct, frais_courrier, periode_debut, periode_fin, date_echeance, statut)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'emise') RETURNING *
  `, [numero, req.body.contrat_id, req.body.societe_id, req.body.domiciliataire_id,
      req.body.montant_ht, req.body.tva_pct || 20, req.body.frais_courrier || 0,
      req.body.periode_debut, req.body.periode_fin, echeance.toISOString().split('T')[0]]);

  res.status(201).json(f);
});

facturesRouter.patch('/:id/payer', param('id').isUUID(), async (req, res) => {
  const { mode_paiement, ref_paiement } = req.body;
  const { rows: [f] } = await query(
    `UPDATE factures SET statut='payee', date_paiement=NOW(), mode_paiement=$2, ref_paiement=$3
     WHERE id=$1 AND statut IN ('emise','impayee') RETURNING *`,
    [req.params.id, mode_paiement || 'virement', ref_paiement || null]
  );
  if (!f) return res.status(404).json({ error: 'Facture introuvable ou déjà payée' });
  res.json(f);
});

// ─── ROUTER ALERTES ───────────────────────────────────────────
const alertesRouter = express.Router();
alertesRouter.use(authenticate);

alertesRouter.get('/', async (req, res) => {
  const { rows } = await query(`
    SELECT a.*, s.nom AS societe_nom
    FROM alertes a
    LEFT JOIN societes s ON a.societe_id = s.id
    WHERE a.traitee = FALSE
    ORDER BY
      CASE a.niveau WHEN 'critical' THEN 1 WHEN 'warning' THEN 2 ELSE 3 END,
      a.created_at DESC
    LIMIT 50
  `);
  res.json(rows);
});

alertesRouter.patch('/:id/traiter', param('id').isUUID(), async (req, res) => {
  const { rows: [a] } = await query(
    `UPDATE alertes SET traitee=TRUE, traitee_par=$2, traitee_le=NOW()
     WHERE id=$1 RETURNING *`,
    [req.params.id, req.user.id]
  );
  if (!a) return res.status(404).json({ error: 'Alerte introuvable' });
  res.json(a);
});

// ─── ROUTER DASHBOARD ─────────────────────────────────────────
const dashboardRouter = express.Router();
dashboardRouter.use(authenticate, scopeDomiciliataire);

dashboardRouter.get('/', async (req, res) => {
  const ids = req.domiciliataire_ids;
  const filter = ids ? 'AND domiciliataire_id = ANY($1)' : '';
  const p = ids ? [ids] : [];

  const [kpis, parDomiciliataire, courrierStats, alertesCount] = await Promise.all([
    query(`
      SELECT
        (SELECT COUNT(*) FROM domiciliataires WHERE actif=TRUE) AS total_domiciliataires,
        (SELECT COUNT(*) FROM societes WHERE statut='actif' ${filter.replace('domiciliataire_id','s.domiciliataire_id')}) AS societes_actives,
        (SELECT COUNT(*) FROM societes WHERE statut='en_formation' ${filter.replace('domiciliataire_id','s.domiciliataire_id')}) AS societes_formation,
        (SELECT COUNT(*) FROM contrats WHERE statut='expire' ${filter}) AS contrats_expires,
        (SELECT COUNT(*) FROM contrats WHERE statut='actif' AND date_fin <= CURRENT_DATE + 30 ${filter}) AS contrats_expirant_30j,
        (SELECT COALESCE(SUM(montant_ht),0) FROM factures WHERE statut='payee' AND EXTRACT(MONTH FROM date_emission)=EXTRACT(MONTH FROM NOW()) ${filter.replace('domiciliataire_id','f.domiciliataire_id')}) AS revenus_mois
    `, p),
    query(`
      SELECT d.nom, COUNT(s.id) AS nb_societes, COALESCE(SUM(f.montant_ht),0) AS revenus_mois
      FROM domiciliataires d
      LEFT JOIN societes s ON s.domiciliataire_id=d.id AND s.statut='actif'
      LEFT JOIN factures f ON f.domiciliataire_id=d.id AND f.statut='payee'
        AND EXTRACT(MONTH FROM f.date_emission)=EXTRACT(MONTH FROM NOW())
      GROUP BY d.id, d.nom ORDER BY nb_societes DESC
    `, []),
    query(`
      SELECT statut, COUNT(*) AS nb
      FROM courriers WHERE date_reception >= NOW() - INTERVAL '30 days' ${filter}
      GROUP BY statut
    `, p),
    query(`
      SELECT niveau, COUNT(*) AS nb FROM alertes WHERE traitee=FALSE GROUP BY niveau
    `, []),
  ]);

  res.json({
    kpis: kpis.rows[0],
    par_domiciliataire: parDomiciliataire.rows,
    courrier_stats: courriersStats.rows,
    alertes_count: alertesCount.rows,
  });
});

module.exports = { contratsRouter, courriersRouter, facturesRouter, alertesRouter, dashboardRouter };
