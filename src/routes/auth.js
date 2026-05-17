const express  = require('express');
const bcrypt   = require('bcryptjs');
const jwt      = require('jsonwebtoken');
const { body, validationResult } = require('express-validator');
const { query, auditLog } = require('../db/pool');
const { authenticate } = require('../middleware/auth');

const router = express.Router();

const generateToken = (userId) =>
  jwt.sign({ userId }, process.env.JWT_SECRET, {
    expiresIn: process.env.JWT_EXPIRES_IN || '8h'
  });

// POST /auth/login
router.post('/login', [
  body('email').isEmail().normalizeEmail(),
  body('password').notEmpty().isLength({ min: 6 }),
], async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array() });

  const { email, password } = req.body;
  try {
    const { rows } = await query(
      'SELECT * FROM users WHERE email = $1 AND actif = TRUE',
      [email]
    );
    if (!rows.length) {
      return res.status(401).json({ error: 'Email ou mot de passe incorrect' });
    }

    const user = rows[0];
    const valid = await bcrypt.compare(password, user.password_hash);
    if (!valid) {
      return res.status(401).json({ error: 'Email ou mot de passe incorrect' });
    }

    await query('UPDATE users SET last_login = NOW() WHERE id = $1', [user.id]);
    await auditLog(user.id, 'LOGIN', 'users', user.id, null, { email });

    const token = generateToken(user.id);
    res.json({
      token,
      user: { id: user.id, email: user.email, nom: user.nom, prenom: user.prenom, role: user.role }
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

// GET /auth/me
router.get('/me', authenticate, async (req, res) => {
  const { rows } = await query(
    `SELECT u.id, u.email, u.nom, u.prenom, u.role, u.tel,
            array_agg(du.domiciliataire_id) AS domiciliataire_ids
     FROM users u
     LEFT JOIN domiciliataire_users du ON u.id = du.user_id
     WHERE u.id = $1
     GROUP BY u.id`,
    [req.user.id]
  );
  res.json(rows[0]);
});

// POST /auth/change-password
router.post('/change-password', authenticate, [
  body('old_password').notEmpty(),
  body('new_password').isLength({ min: 8 }),
], async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array() });

  const { old_password, new_password } = req.body;
  const { rows } = await query('SELECT password_hash FROM users WHERE id = $1', [req.user.id]);

  const valid = await bcrypt.compare(old_password, rows[0].password_hash);
  if (!valid) return res.status(400).json({ error: 'Ancien mot de passe incorrect' });

  const hash = await bcrypt.hash(new_password, parseInt(process.env.BCRYPT_ROUNDS || '12'));
  await query('UPDATE users SET password_hash = $1 WHERE id = $2', [hash, req.user.id]);
  await auditLog(req.user.id, 'CHANGE_PASSWORD', 'users', req.user.id, null, null);

  res.json({ message: 'Mot de passe mis à jour avec succès' });
});

module.exports = router;
