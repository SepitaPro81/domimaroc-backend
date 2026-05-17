-- ============================================================
-- DomiMaroc - Schéma PostgreSQL complet
-- Plateforme multi-domiciliataires marocaine
-- Conforme au décret n°2.20.950 du 26 juin 2021
-- Loi 15.95 - Art. 2.544 & 7.544 Code de commerce
-- ============================================================

-- Extension pour UUID
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- ─── ENUM TYPES ─────────────────────────────────────────────
CREATE TYPE statut_societe   AS ENUM ('en_formation', 'actif', 'suspendu', 'expire', 'resilie');
CREATE TYPE statut_contrat   AS ENUM ('brouillon', 'signe', 'actif', 'expire', 'resilie');
CREATE TYPE statut_courrier  AS ENUM ('recu', 'notifie', 'reexpédie', 'retourne', 'refuse');
CREATE TYPE type_courrier    AS ENUM ('normal', 'recommande', 'chronopost', 'mandat', 'administratif', 'judiciaire');
CREATE TYPE statut_facture   AS ENUM ('brouillon', 'emise', 'payee', 'impayee', 'annulee');
CREATE TYPE statut_document  AS ENUM ('manquant', 'recu', 'expire', 'rejete');
CREATE TYPE freq_facturation AS ENUM ('mensuelle', 'trimestrielle', 'semestrielle', 'annuelle');
CREATE TYPE role_user        AS ENUM ('superadmin', 'admin_domiciliataire', 'gestionnaire', 'client');
CREATE TYPE forme_juridique  AS ENUM ('SARL', 'SARL_AU', 'SA', 'SNC', 'SCS', 'GIE', 'Auto_entrepreneur');

-- ─── USERS ──────────────────────────────────────────────────
CREATE TABLE users (
  id            UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  email         VARCHAR(255) UNIQUE NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  nom           VARCHAR(100) NOT NULL,
  prenom        VARCHAR(100) NOT NULL,
  tel           VARCHAR(20),
  role          role_user NOT NULL DEFAULT 'gestionnaire',
  actif         BOOLEAN NOT NULL DEFAULT TRUE,
  last_login    TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ─── DOMICILIATAIRES ────────────────────────────────────────
CREATE TABLE domiciliataires (
  id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  nom             VARCHAR(255) NOT NULL,
  forme_juridique forme_juridique NOT NULL DEFAULT 'SARL',
  ice             VARCHAR(20) UNIQUE NOT NULL,
  rc              VARCHAR(20),
  if_number       VARCHAR(20),         -- Identifiant Fiscal
  tp              VARCHAR(20),         -- Taxe Professionnelle
  cnss            VARCHAR(20),
  adresse         TEXT NOT NULL,
  ville           VARCHAR(100) NOT NULL,
  code_postal     VARCHAR(10),
  tel             VARCHAR(20),
  email           VARCHAR(255),
  site_web        VARCHAR(255),
  gerant_nom      VARCHAR(255) NOT NULL,
  gerant_cin      VARCHAR(20),
  logo_url        VARCHAR(500),
  actif           BOOLEAN NOT NULL DEFAULT TRUE,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Lier un user à un domiciliataire
CREATE TABLE domiciliataire_users (
  user_id            UUID REFERENCES users(id) ON DELETE CASCADE,
  domiciliataire_id  UUID REFERENCES domiciliataires(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, domiciliataire_id)
);

-- ─── SOCIETES DOMICILIEES ────────────────────────────────────
CREATE TABLE societes (
  id                UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  domiciliataire_id UUID NOT NULL REFERENCES domiciliataires(id) ON DELETE RESTRICT,
  nom               VARCHAR(255) NOT NULL,
  forme_juridique   forme_juridique NOT NULL DEFAULT 'SARL',
  ice               VARCHAR(20) UNIQUE,
  rc                VARCHAR(50),
  if_number         VARCHAR(20),
  tp                VARCHAR(20),
  cnss              VARCHAR(20),
  capital           DECIMAL(15,2),     -- Capital social en MAD
  objet_social      TEXT,
  statut            statut_societe NOT NULL DEFAULT 'en_formation',
  adresse_siege     TEXT NOT NULL,     -- = adresse domiciliataire
  adresse_reexpedition TEXT,           -- adresse personnelle du gérant
  email_contact     VARCHAR(255),
  tel_contact       VARCHAR(20),
  date_creation_prevue DATE,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ─── REPRESENTANTS (gérants, cogérants) ────────────────────
CREATE TABLE representants (
  id           UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  societe_id   UUID NOT NULL REFERENCES societes(id) ON DELETE CASCADE,
  nom          VARCHAR(100) NOT NULL,
  prenom       VARCHAR(100) NOT NULL,
  nationalite  VARCHAR(100) NOT NULL DEFAULT 'Marocaine',
  type_piece   VARCHAR(30) NOT NULL DEFAULT 'CIN', -- CIN | Passeport
  num_piece    VARCHAR(30) NOT NULL,
  date_exp_piece DATE,
  date_naissance DATE,
  lieu_naissance VARCHAR(100),
  adresse_perso TEXT,
  email        VARCHAR(255),
  tel          VARCHAR(20),
  qualite      VARCHAR(50) NOT NULL DEFAULT 'Gérant', -- Gérant | Cogérant | DG | Admin
  actif        BOOLEAN NOT NULL DEFAULT TRUE,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ─── CONTRATS ────────────────────────────────────────────────
CREATE TABLE contrats (
  id                UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  reference         VARCHAR(50) UNIQUE NOT NULL, -- ex: CONT-DAT-2026-042
  societe_id        UUID NOT NULL REFERENCES societes(id) ON DELETE RESTRICT,
  domiciliataire_id UUID NOT NULL REFERENCES domiciliataires(id) ON DELETE RESTRICT,
  statut            statut_contrat NOT NULL DEFAULT 'brouillon',
  date_debut        DATE NOT NULL,
  date_fin          DATE NOT NULL,
  duree_mois        INTEGER NOT NULL DEFAULT 12,
  reconductible     BOOLEAN NOT NULL DEFAULT TRUE,
  honoraires_ht     DECIMAL(10,2) NOT NULL,  -- MAD HT/mois
  tva_pct           DECIMAL(5,2) NOT NULL DEFAULT 20.00,
  honoraires_ttc    DECIMAL(10,2) GENERATED ALWAYS AS (honoraires_ht * (1 + tva_pct/100)) STORED,
  freq_facturation  freq_facturation NOT NULL DEFAULT 'mensuelle',
  date_signature    DATE,
  date_legalisation DATE,
  signe_par_domiciliataire VARCHAR(255),
  signe_par_domicilie      VARCHAR(255),
  num_legalisation  VARCHAR(100),   -- numéro apposé par le légalisateur (ex: 2479)
  pdf_contrat_url   VARCHAR(500),
  pdf_attestation_url VARCHAR(500),
  notes             TEXT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Séquence de numérotation des contrats
CREATE SEQUENCE contrat_seq START 1;

-- ─── DOSSIER DOMICILIATION ───────────────────────────────────
-- Documents requis par le décret 2.20.950
CREATE TABLE documents_dossier (
  id             UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  societe_id     UUID NOT NULL REFERENCES societes(id) ON DELETE CASCADE,
  type_document  VARCHAR(100) NOT NULL,
  -- Types: 'piece_identite_gerant', 'statuts', 'specimen_cheque',
  --        'adresse_gerant', 'inscription_rc', 'extrait_rc'
  representant_id UUID REFERENCES representants(id),
  statut         statut_document NOT NULL DEFAULT 'manquant',
  nom_fichier    VARCHAR(255),
  url_fichier    VARCHAR(500),
  date_reception DATE,
  date_expiration DATE,
  notes          TEXT,
  uploaded_by    UUID REFERENCES users(id),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ─── COURRIER ────────────────────────────────────────────────
CREATE TABLE courriers (
  id                UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  societe_id        UUID NOT NULL REFERENCES societes(id) ON DELETE RESTRICT,
  domiciliataire_id UUID NOT NULL REFERENCES domiciliataires(id),
  type_courrier     type_courrier NOT NULL DEFAULT 'normal',
  expediteur        VARCHAR(255),
  num_recommande    VARCHAR(50),   -- numéro de suivi si recommandé
  date_reception    DATE NOT NULL DEFAULT CURRENT_DATE,
  date_limite_notif DATE GENERATED ALWAYS AS (date_reception + INTERVAL '15 days') STORED,
  -- Délai légal 15 jours art.3 contrat type
  statut            statut_courrier NOT NULL DEFAULT 'recu',
  date_notification DATE,
  notifie_par       UUID REFERENCES users(id),
  date_reexpedition DATE,
  reexpédie_par     UUID REFERENCES users(id),
  frais_reexpedition DECIMAL(8,2),  -- en MAD, à facturer au domicilié
  scan_url          VARCHAR(500),
  notes             TEXT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ─── FACTURATION ─────────────────────────────────────────────
CREATE TABLE factures (
  id                UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  numero            VARCHAR(50) UNIQUE NOT NULL,  -- FAC-2026-042
  contrat_id        UUID NOT NULL REFERENCES contrats(id) ON DELETE RESTRICT,
  societe_id        UUID NOT NULL REFERENCES societes(id),
  domiciliataire_id UUID NOT NULL REFERENCES domiciliataires(id),
  statut            statut_facture NOT NULL DEFAULT 'brouillon',
  periode_debut     DATE NOT NULL,
  periode_fin       DATE NOT NULL,
  montant_ht        DECIMAL(10,2) NOT NULL,
  tva_pct           DECIMAL(5,2) NOT NULL DEFAULT 20.00,
  montant_tva       DECIMAL(10,2) GENERATED ALWAYS AS (montant_ht * tva_pct / 100) STORED,
  montant_ttc       DECIMAL(10,2) GENERATED ALWAYS AS (montant_ht * (1 + tva_pct/100)) STORED,
  frais_courrier    DECIMAL(8,2) NOT NULL DEFAULT 0,
  date_emission     DATE NOT NULL DEFAULT CURRENT_DATE,
  date_echeance     DATE NOT NULL,
  date_paiement     DATE,
  mode_paiement     VARCHAR(50),   -- virement | chèque | espèces | carte
  ref_paiement      VARCHAR(100),
  pdf_url           VARCHAR(500),
  notes             TEXT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE SEQUENCE facture_seq START 1;

-- ─── ALERTES SYSTEME ─────────────────────────────────────────
CREATE TABLE alertes (
  id           UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  type         VARCHAR(50) NOT NULL,  -- 'contrat_expire' | 'courrier_urgent' | 'dossier_incomplet' | 'facture_impayee' | 'rc_manquant' | 'piece_expire'
  niveau       VARCHAR(20) NOT NULL DEFAULT 'warning', -- 'critical' | 'warning' | 'info'
  societe_id   UUID REFERENCES societes(id),
  contrat_id   UUID REFERENCES contrats(id),
  courrier_id  UUID REFERENCES courriers(id),
  facture_id   UUID REFERENCES factures(id),
  titre        VARCHAR(255) NOT NULL,
  message      TEXT NOT NULL,
  traitee      BOOLEAN NOT NULL DEFAULT FALSE,
  traitee_par  UUID REFERENCES users(id),
  traitee_le   TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ─── JOURNAL D'AUDIT ─────────────────────────────────────────
CREATE TABLE audit_log (
  id         UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id    UUID REFERENCES users(id),
  action     VARCHAR(100) NOT NULL,  -- 'CREATE_CONTRAT' | 'NOTIFY_COURRIER' etc.
  table_name VARCHAR(100),
  record_id  UUID,
  old_data   JSONB,
  new_data   JSONB,
  ip_address INET,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ─── INDEX ───────────────────────────────────────────────────
CREATE INDEX idx_societes_domiciliataire  ON societes(domiciliataire_id);
CREATE INDEX idx_societes_statut          ON societes(statut);
CREATE INDEX idx_contrats_societe         ON contrats(societe_id);
CREATE INDEX idx_contrats_statut          ON contrats(statut);
CREATE INDEX idx_contrats_date_fin        ON contrats(date_fin);
CREATE INDEX idx_courriers_societe        ON courriers(societe_id);
CREATE INDEX idx_courriers_statut         ON courriers(statut);
CREATE INDEX idx_courriers_date_limite    ON courriers(date_limite_notif);
CREATE INDEX idx_factures_societe         ON factures(societe_id);
CREATE INDEX idx_factures_statut          ON factures(statut);
CREATE INDEX idx_alertes_niveau           ON alertes(niveau);
CREATE INDEX idx_alertes_traitee          ON alertes(traitee);
CREATE INDEX idx_audit_user               ON audit_log(user_id);
CREATE INDEX idx_audit_created            ON audit_log(created_at);

-- ─── TRIGGERS - updated_at auto ──────────────────────────────
CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS TRIGGER AS $$
BEGIN NEW.updated_at = NOW(); RETURN NEW; END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_users_updated          BEFORE UPDATE ON users          FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_domiciliataires_updated BEFORE UPDATE ON domiciliataires FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_societes_updated       BEFORE UPDATE ON societes       FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_contrats_updated       BEFORE UPDATE ON contrats       FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_courriers_updated      BEFORE UPDATE ON courriers      FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_factures_updated       BEFORE UPDATE ON factures       FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_documents_updated      BEFORE UPDATE ON documents_dossier FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ─── TRIGGER - Alerte automatique contrat expirant ───────────
CREATE OR REPLACE FUNCTION alerte_contrat_expirant()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW.date_fin <= CURRENT_DATE + INTERVAL '30 days'
     AND NEW.statut = 'actif'
     AND NOT EXISTS (
       SELECT 1 FROM alertes
       WHERE contrat_id = NEW.id AND type = 'contrat_expire' AND traitee = FALSE
     )
  THEN
    INSERT INTO alertes(type, niveau, societe_id, contrat_id, titre, message)
    VALUES (
      'contrat_expire', 'warning', NEW.societe_id, NEW.id,
      'Contrat expirant dans 30 jours',
      format('Le contrat %s expire le %s. Préparer le renouvellement.', NEW.reference, NEW.date_fin)
    );
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_alerte_contrat
  AFTER INSERT OR UPDATE ON contrats
  FOR EACH ROW EXECUTE FUNCTION alerte_contrat_expirant();

-- ─── TRIGGER - Alerte courrier dépassement 15j ───────────────
CREATE OR REPLACE FUNCTION alerte_courrier_urgent()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW.statut = 'recu'
     AND NEW.date_limite_notif <= CURRENT_DATE
     AND NOT EXISTS (
       SELECT 1 FROM alertes
       WHERE courrier_id = NEW.id AND type = 'courrier_urgent' AND traitee = FALSE
     )
  THEN
    INSERT INTO alertes(type, niveau, societe_id, courrier_id, titre, message)
    VALUES (
      'courrier_urgent', 'critical', NEW.societe_id, NEW.id,
      'Délai légal de notification dépassé',
      format('Courrier reçu le %s — délai légal 15 jours expiré. Notification urgente requise.', NEW.date_reception)
    );
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_alerte_courrier
  AFTER INSERT OR UPDATE ON courriers
  FOR EACH ROW EXECUTE FUNCTION alerte_courrier_urgent();

-- ─── DONNÉES INITIALES ───────────────────────────────────────
INSERT INTO users(email, password_hash, nom, prenom, role) VALUES
('admin@domimaroc.ma', '$2b$12$placeholder_hash_here', 'KHABBOU', 'Lahcen', 'superadmin');

INSERT INTO domiciliataires(nom, forme_juridique, ice, rc, if_number, tp, adresse, ville, tel, email, gerant_nom, gerant_cin) VALUES
('DAR AL TAWTINE SARL AU', 'SARL_AU', '00 3508308 0000 64', '625247', '65937738', '36302528',
 '100, Boulevard Moulay Idriss 1er, Résidence Tanaim, Esc. B, 1er Etage, Appt n°1, Quartier des Hôpitaux',
 'Casablanca', '05 20 55 45 00', 'daraltawtine@gmail.com', 'KHABBOU Lahcen', 'VA76570');
