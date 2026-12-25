# 0002 — Phone number + one-time code identity

Accounts are identified by a verified phone number with hashed, rate-limited Contact Discovery. One-time codes go out through a provider chain: Telegram Gateway ($0.01 per delivered code, Telegram users only), then TurboSMS (Ukrainian SMS, registered sender name), then Twilio Verify as emergency fallback (~$0.28 per code to Ukraine). We chose phone identity over usernames because zero-effort discovery is the expected UX here. The costs: per-code spend, toll-fraud and SIM-swap mitigation (opt-in Registration Lock), and phone numbers as sensitive data that never appear in logs.

Status: accepted (2026-10-02)
