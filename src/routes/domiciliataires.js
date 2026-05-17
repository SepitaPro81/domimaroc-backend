const express = require('express');
const { body, param, validationResult } = require('express-validator');
const { query, auditLog } = require('../db/pool');
const { authenticate, authorize } = require('../middleware/auth');

const router = express.Router();
router.use(authenticate);

router.get('/', async (req, res) => {
  const { rows } = await query(`
    SELECT d.*,
      COUNT(DISTINCT s.id) AS nb_societes,
      COUNT(DISTINCT c.id) FILTER (WHERE c.statut = 'actif') AS nb_contrats_actifs,
      COALESCE(SUM(f.montant_ht) FILTER (WHERE f.statut = 'payee'
        AND EXTRACT(MONTH FROM f.date_emission) = EXTRACT(MONTH FROM NOW())), 0) AS revenus_mois
    FROM domiciliataires d
    LEFT JOIN societes s ON s.domiciliataire_id = d.id
    LEFT JOIN contrats c ON c.domiciliataire_id = d.id
    LEFT JOIN factures f ON f.domiciliataire_id = d.id
    GROUP BY d.id
    ORDER BY d.nom
  `);
  res.json(rows);
});

router.get('/:id', param('id').isUUID(), async (req, res) => {
  const { rows } = await query('SELECT * FROM domiciliataires WHERE id = $1', [req.params.id]);
  if (!rows.length) return res.status(404).json({ error: 'Domiciliataire introuvable' });
  res.json(rows[0]);
});

router.post('/', authorize('superadmin'), [
  body('nom').notEmpty().trim(),
  body('ice').notEmpty().trim(),
  body('adresse').notEmpty(),
  body('ville').notEmpty(),
  body('gerant_nom').notEmpty(),
], async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array() });

  const { nom, forme_juridique, ice, rc, if_number, tp, cnss, adresse, ville,
          tel, email, gerant_nom, gerant_cin } = req.body;

  try {
    const { rows: [d] } = await query(`
      INSERT INTO domiciliataires(nom, forme_juridique, ice, rc, if_number, tp, cnss,
        adresse, ville, tel, email, gerant_nom, gerant_cin)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *
    `, [nom, forme_juridique || 'SARL', ice, rc, if_number, tp, cnss,
        adresse, ville, tel, email, gerant_nom, gerant_cin]);

    await auditLog(req.user.id, 'CREATE_DOMICILIATAIRE', 'domiciliataires', d.id, null, d);
    res.status(201).json(d);
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ error: 'ICE déjà existant' });
    throw err;
  }
});

router.patch('/:id', authorize('superadmin'), param('id').isUUID(), async (req, res) => {
  const allowed = ['nom', 'tel', 'email', 'adresse', 'ville', 'gerant_nom', 'actif'];
  const updates = Object.fromEntries(Object.entries(req.body).filter(([k]) => allowed.includes(k)));
  if (!Object.keys(updates).length) return res.status(400).json({ error: 'Aucun champ valide' });

  const sets = Object.keys(updates).map((k, i) => `${k} = $${i + 2}`).join(', ');
  const { rows: [d] } = await query(
    `UPDATE domiciliataires SET ${sets} WHERE id = $1 RETURNING *`,
    [req.params.id, ...Object.values(updates)]
  );
  if (!d) return res.status(404).json({ error: 'Domiciliataire introuvable' });
  res.json(d);
});

module.exports = router;
