CREATE INDEX IF NOT EXISTS idx_audit_log_cash_forecast_latest
  ON audit_log (business_id, location_id, entity_id, id DESC)
  WHERE action = 'cash_forecast.schedule' AND entity = 'cash_forecast';
