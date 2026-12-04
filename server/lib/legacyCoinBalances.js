import crypto from 'node:crypto';

// Preserve old records while moving any remaining coins into the ordinary wallet once.
export async function migrateLegacyCoinBalances(client) {
  await client.query('BEGIN');
  try {
    const users=(await client.query('SELECT id FROM users ORDER BY id FOR UPDATE')).rows;
    const lots=(await client.query('SELECT id,user_id,remaining FROM membership_coin_lots WHERE remaining>0 ORDER BY user_id,id FOR UPDATE')).rows;
    const known=new Set(users.map(user=>user.id));
    const totals=new Map();
    for(const lot of lots){
      if(!known.has(lot.user_id))throw new Error('Legacy coin balance has no associated user');
      totals.set(lot.user_id,(totals.get(lot.user_id)||0)+Number(lot.remaining));
    }
    for(const [userId,amount] of totals){
      if(!Number.isSafeInteger(amount)||amount<=0)throw new Error('Invalid legacy coin balance');
      const {rows}=await client.query('UPDATE users SET paid_balance=paid_balance+$1 WHERE id=$2 RETURNING paid_balance',[amount,userId]);
      await client.query('INSERT INTO wallet_tx(id,user_id,kind,amount,balance,ref,created_at) VALUES($1,$2,$3,$4,$5,$6,$7)',
        ['tx_'+crypto.randomBytes(12).toString('hex'),userId,'adjust',amount,rows[0].paid_balance,'历史金币余额合并，永久有效',Date.now()]);
    }
    if(lots.length)await client.query('UPDATE membership_coin_lots SET remaining=0 WHERE remaining>0');
    await client.query('COMMIT');
  }catch(error){await client.query('ROLLBACK');throw error;}
}
