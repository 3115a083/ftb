import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { ensureCatalog } from './catalog.js';
const { Pool } = pg;
// Calendar dates must not shift when the host timezone changes.
pg.types.setTypeParser(1082,value=>value);
export const db = new Pool({ connectionString: process.env.DATABASE_URL, max: Number(process.env.PG_POOL_MAX||4), idleTimeoutMillis:30000, connectionTimeoutMillis:10000 });

export async function migrate() {
  await db.query(`
    CREATE TABLE IF NOT EXISTS settings(
      id int PRIMARY KEY DEFAULT 1 CHECK(id=1),
      title text NOT NULL DEFAULT 'Flunkyball Turnier',
      description text NOT NULL DEFAULT '',
      sport_name varchar(80) NOT NULL DEFAULT 'Flunkyball',
      logo text,
      primary_color varchar(7) NOT NULL DEFAULT '#15803D',
      secondary_color varchar(7) NOT NULL DEFAULT '#111111',
      accent_color varchar(7) NOT NULL DEFAULT '#FFFFFF',
      rules text NOT NULL DEFAULT '',
      rules_html text NOT NULL DEFAULT '',
      ticker text NOT NULL DEFAULT '',
      ticker_enabled boolean NOT NULL DEFAULT false,
      winner_team_id int,
      tournament_finished boolean NOT NULL DEFAULT false,
      final_mode varchar(10) NOT NULL DEFAULT 'single',
      knockout_size int,
      onboarding_done boolean NOT NULL DEFAULT false,
      version bigint NOT NULL DEFAULT 1,
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    INSERT INTO settings(id) VALUES(1) ON CONFLICT DO NOTHING;
    ALTER TABLE settings ADD COLUMN IF NOT EXISTS description text NOT NULL DEFAULT '';
    ALTER TABLE settings ADD COLUMN IF NOT EXISTS sport_name varchar(80) NOT NULL DEFAULT 'Flunkyball';
    ALTER TABLE settings ADD COLUMN IF NOT EXISTS rules_html text NOT NULL DEFAULT '';
    ALTER TABLE settings ADD COLUMN IF NOT EXISTS winner_team_id int;
    ALTER TABLE settings ADD COLUMN IF NOT EXISTS tournament_finished boolean NOT NULL DEFAULT false;
    ALTER TABLE settings ADD COLUMN IF NOT EXISTS final_mode varchar(10) NOT NULL DEFAULT 'single';
    ALTER TABLE settings ADD COLUMN IF NOT EXISTS knockout_size int;
    ALTER TABLE settings ADD COLUMN IF NOT EXISTS onboarding_done boolean NOT NULL DEFAULT false;
    ALTER TABLE settings ADD COLUMN IF NOT EXISTS version bigint NOT NULL DEFAULT 1;
    ALTER TABLE settings ADD COLUMN IF NOT EXISTS demo_enabled boolean NOT NULL DEFAULT false;

    CREATE TABLE IF NOT EXISTS teams(
      id serial PRIMARY KEY,name varchar(100) NOT NULL,logo text,group_name varchar(40),
      disqualified boolean NOT NULL DEFAULT false,is_demo boolean NOT NULL DEFAULT false,
      rank_override int,version bigint NOT NULL DEFAULT 1,created_at timestamptz NOT NULL DEFAULT now(),UNIQUE(name,is_demo)
    );
    ALTER TABLE teams ADD COLUMN IF NOT EXISTS is_demo boolean NOT NULL DEFAULT false;
    ALTER TABLE teams ADD COLUMN IF NOT EXISTS rank_override int;
    ALTER TABLE teams ADD COLUMN IF NOT EXISTS version bigint NOT NULL DEFAULT 1;

    CREATE TABLE IF NOT EXISTS games(
      id serial PRIMARY KEY,group_name varchar(40),phase varchar(20) NOT NULL DEFAULT 'group',round_label varchar(80),
      round_no int,slot_no int,series_key varchar(80),series_game int,
      home_team_id int NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
      away_team_id int NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
      winner_team_id int REFERENCES teams(id) ON DELETE SET NULL,starts_at timestamptz,venue varchar(100),
      status varchar(20) NOT NULL DEFAULT 'scheduled',is_demo boolean NOT NULL DEFAULT false,version bigint NOT NULL DEFAULT 1,
      CHECK(home_team_id<>away_team_id)
    );
    ALTER TABLE games ADD COLUMN IF NOT EXISTS phase varchar(20) NOT NULL DEFAULT 'group';
    ALTER TABLE games ADD COLUMN IF NOT EXISTS round_label varchar(80);
    ALTER TABLE games ADD COLUMN IF NOT EXISTS round_no int;
    ALTER TABLE games ADD COLUMN IF NOT EXISTS slot_no int;
    ALTER TABLE games ADD COLUMN IF NOT EXISTS series_key varchar(80);
    ALTER TABLE games ADD COLUMN IF NOT EXISTS series_game int;
    ALTER TABLE games ADD COLUMN IF NOT EXISTS winner_team_id int REFERENCES teams(id) ON DELETE SET NULL;
    ALTER TABLE games ADD COLUMN IF NOT EXISTS is_demo boolean NOT NULL DEFAULT false;
    ALTER TABLE games ADD COLUMN IF NOT EXISTS version bigint NOT NULL DEFAULT 1;
    UPDATE settings SET demo_enabled=true WHERE id=1 AND NOT demo_enabled AND EXISTS(SELECT 1 FROM teams WHERE is_demo);

    CREATE TABLE IF NOT EXISTS sponsors(
      id serial PRIMARY KEY,name varchar(120) NOT NULL,logo text,url text,sort_order int NOT NULL DEFAULT 0,created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS admin_locks(scope varchar(80) PRIMARY KEY,telegram_user_id bigint NOT NULL,expires_at timestamptz NOT NULL);
    CREATE TABLE IF NOT EXISTS audit_log(id bigserial PRIMARY KEY,telegram_user_id bigint NOT NULL,action text NOT NULL,details jsonb NOT NULL DEFAULT '{}'::jsonb,created_at timestamptz NOT NULL DEFAULT now());
  `);
  await db.query(await readFile(new URL('./operations.sql', import.meta.url), 'utf8'));
  const catalogClient=await db.connect();try{await catalogClient.query('BEGIN');await catalogClient.query('SELECT id FROM event_control WHERE id=1 FOR UPDATE');await ensureCatalog(catalogClient);await catalogClient.query('COMMIT');}catch(e){await catalogClient.query('ROLLBACK');throw e;}finally{catalogClient.release();}
  const initialMode=process.env.INSTANCE_MODE||'classic';
  if(!['classic','turbo'].includes(initialMode))throw Error('INSTANCE_MODE muss classic oder turbo sein.');
  await db.query('UPDATE event_control SET mode=$1,mode_initialized=true,site_methods=CASE WHEN $2 THEN $3::jsonb ELSE site_methods END WHERE id=1 AND NOT mode_initialized',[initialMode,initialMode==='turbo'&&process.env.TURBO_PRIVATE==='1',JSON.stringify(['telegram'])]);
  for (const id of (process.env.TELEGRAM_ADMIN_IDS || '').split(',').map(x=>x.trim()).filter(x=>/^\d+$/.test(x))) {
    await db.query("INSERT INTO staff(telegram_id,display_name,role) VALUES($1,$2,'admin') ON CONFLICT DO NOTHING", [id, 'Administration']);
  }
}
export async function audit(userId,action,details={}){await db.query('INSERT INTO audit_log(telegram_user_id,action,details) VALUES($1,$2,$3)',[userId,action,details])}
export async function acquireLock(scope,userId,ttl=180){const c=await db.connect();try{await c.query('BEGIN');await c.query('DELETE FROM admin_locks WHERE expires_at<now()');const x=(await c.query('SELECT telegram_user_id FROM admin_locks WHERE scope=$1 FOR UPDATE',[scope])).rows[0];if(x&&String(x.telegram_user_id)!==String(userId)){await c.query('ROLLBACK');return{ok:false}}await c.query(`INSERT INTO admin_locks(scope,telegram_user_id,expires_at) VALUES($1,$2,now()+($3||' seconds')::interval) ON CONFLICT(scope) DO UPDATE SET telegram_user_id=EXCLUDED.telegram_user_id,expires_at=EXCLUDED.expires_at`,[scope,userId,ttl]);await c.query('COMMIT');return{ok:true}}finally{c.release()}}
export async function releaseLock(scope,userId){await db.query('DELETE FROM admin_locks WHERE scope=$1 AND telegram_user_id=$2',[scope,userId])}
