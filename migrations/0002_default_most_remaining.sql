-- Prefer credit-aware balancing now that local deduction is enabled.
UPDATE settings
SET strategy = 'most_remaining'
WHERE id = 1 AND strategy = 'least_requests';
