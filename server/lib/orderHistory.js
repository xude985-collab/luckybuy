// Clearing participation history hides its customer/fulfilment views. Original
// tickets and receipts remain available to allocation, accounting and replay.
export const visibleDrawHistory="NOT (p.catalog_archived AND EXISTS (SELECT 1 FROM orders cleared WHERE cleared.product_id=p.id AND cleared.user_id=d.winner_user_id AND cleared.deleted_at IS NOT NULL) AND NOT EXISTS (SELECT 1 FROM orders retained WHERE retained.product_id=p.id AND retained.user_id=d.winner_user_id AND retained.deleted_at IS NULL))";
