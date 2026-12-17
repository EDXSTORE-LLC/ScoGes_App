# Hosted password recovery validation

Historical evidence from the protected diagnostic Preview on December 16, 2026.
Recovery email issuance succeeded, but some links returned the invalid or
expired link notice. The investigation traced verifier writes, browser cookie
delivery, proxy handling, the callback, and the Supabase token exchange.

In a delayed attempt, the verifier reached the callback and Supabase rejected
the token exchange with `flow_state_expired`. In the controlled retest,
verification took approximately 44 seconds and the exchange succeeded after
approximately 46 seconds. The password form loaded and the owner updated the
password. The old password was rejected, the new password signed in, the
dashboard loaded, and replaying the original link was rejected.

The reviewed Preview's cookie-delivery path worked. The evidence establishes
provider flow-state expiry for the observed exchange rejection. The cause of an
earlier `missing_verifier` event remains unresolved, and the evidence does not
establish a universal expiry threshold.

For future hosted validation, get the owner ready before issuing one recovery
email. Open the newest link promptly in the requesting browser and record only
safe outcomes and timestamps.
