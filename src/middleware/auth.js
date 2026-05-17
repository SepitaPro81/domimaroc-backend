const jwt = require('jsonwebtoken');
const { query } = require('../db/pool');

/**
 * Vérifie le token JWT et charge l'utilisateur
 */
const authenticate = async (req, res, next) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader?.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'Token manquant ou invalide' });
    }

    const token = authHeader.split(' ')[1];
    const decoded = jwt.verify(token, process.env.JWT_SECRET);

    const { rows } = await query(
      'SELECT id, email, nom, prenom, role, actif FROM users WHERE id = $1',
      [decoded.userId]
    );

    if (!rows.length || !rows[0].actif) {
      return res.status(401).json({ error: 'Utilisateur inactif ou introuvable' });
    }

    req.user = rows[0];
    next();
  } catch (err) {
    if (err.name === 'TokenExpiredError') {
      return res.status(401).json({ error: 'Session expirée, reconnectez-vous' });
    }
    return res.status(401).json({ error: 'Token invalide' });
  }
};

/**
 * Vérifie le rôle de l'utilisateur
 */
const authorize = (...roles) => (req, res, next) => {
  if (!roles.includes(req.user?.role)) {
    return res.status(403).json({ error: 'Accès non autorisé pour ce rôle' });
  }
  next();
};

/**
 * Filtre les données selon le domiciliataire de l'utilisateur
 * (un admin_domiciliataire ne voit que ses propres sociétés)
 */
const scopeDomiciliataire = async (req, res, next) => {
  if (req.user.role === 'superadmin') {
    req.domiciliataire_ids = null; // accès total
    return next();
  }

  const { rows } = await query(
    'SELECT domiciliataire_id FROM domiciliataire_users WHERE user_id = $1',
    [req.user.id]
  );
  req.domiciliataire_ids = rows.map(r => r.domiciliataire_id);
  next();
};

module.exports = { authenticate, authorize, scopeDomiciliataire };
