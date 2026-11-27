// Example only. deploy.sh writes the real js/config.js (ignored by Git) from the
// CloudFormation outputs. The Turnstile SITE key is public by design.
window.NURSERYLINK_CONFIG = {
  apiBaseUrl: 'http://localhost:4566/restapis/API_ID/v1/_user_request_',
  turnstileSiteKey: '1x00000000000000000000AA',
};
