import pool from '../db.js';

// Only a verified first payment unlocks flexible top-ups. Balances and admin test credits are not proof of payment.
export async function rechargeAccess(userId, client=pool) {
  const {rows}=await client.query('SELECT EXISTS(SELECT 1 FROM memberships WHERE user_id=$1 AND last_paid_at IS NOT NULL) AS unlocked',[userId]);
  return rows[0]?.unlocked===true;
}
