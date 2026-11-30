// Client state is encrypted by amsg-server. The database needs only the row keys to serialize
// cancellation with settlement, and to keep the first committed station result immutable.
export const voyageReceiptFenceSql = `CREATE TRIGGER IF NOT EXISTS sully_voyage_receipt_once
BEFORE INSERT ON client_state
WHEN NEW.namespace GLOB 'amsg:voyage:*' AND NEW.key GLOB 'experience:[0-9]*'
 AND EXISTS (SELECT 1 FROM client_state WHERE user_id=NEW.user_id AND namespace=NEW.namespace
             AND key IN ('cancelled', NEW.key))
BEGIN SELECT RAISE(IGNORE); END`;

interface FenceDb { prepare(sql:string):{run():Promise<unknown>} }
export function hasVoyageD1(db:unknown):db is FenceDb {
    return !!db && typeof db==='object' && 'prepare' in db && typeof db.prepare==='function';
}
const ready=new WeakMap<FenceDb,Promise<void>>();
export async function ensureVoyageReceiptFence(db:FenceDb) {
    let pending=ready.get(db);
    if (!pending) {
        pending=Promise.all([voyageReceiptFenceSql,
            `CREATE TRIGGER IF NOT EXISTS sully_voyage_route_closed BEFORE INSERT ON client_state
            WHEN NEW.namespace GLOB 'amsg:voyage:*' AND NEW.key GLOB 'experience:[0-9]*'
            AND EXISTS (SELECT 1 FROM client_state WHERE user_id=NEW.user_id AND namespace=NEW.namespace AND key GLOB 'handoff:[0-9]*')
            BEGIN SELECT RAISE(IGNORE); END`,
            `CREATE TRIGGER IF NOT EXISTS sully_voyage_handoff_once BEFORE INSERT ON client_state
            WHEN NEW.namespace GLOB 'amsg:voyage:*' AND NEW.key GLOB 'handoff:[0-9]*'
            AND (EXISTS (SELECT 1 FROM client_state WHERE user_id=NEW.user_id AND namespace=NEW.namespace
                AND (key='cancelled' OR key GLOB 'handoff:[0-9]*'))
                OR CAST(substr(NEW.key,9) AS INTEGER) != (SELECT COUNT(*) FROM client_state WHERE user_id=NEW.user_id
                    AND namespace=NEW.namespace AND key GLOB 'experience:[0-9]*'))
            BEGIN SELECT RAISE(IGNORE); END`
        ].map(sql=>db.prepare(sql).run())).then(()=>undefined).catch(error=>{ready.delete(db);throw error;});
        ready.set(db,pending);
    }
    await pending;
}
