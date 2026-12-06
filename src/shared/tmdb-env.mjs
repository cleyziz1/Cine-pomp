// Aceita também nomes comuns usados ao cadastrar a chave no painel da Cloudflare,
// para que a identificação automática de capas não pare por causa do nome do segredo.
export const TMDB_TOKEN_NAMES = ['TMDB_READ_ACCESS_TOKEN', 'TMDB_ACCESS_TOKEN', 'TMDB_READ_TOKEN', 'TMDB_BEARER_TOKEN', 'TMDB_TOKEN', 'TMDB_API_TOKEN', 'TMDB_V4_TOKEN'];
export const TMDB_KEY_NAMES = ['TMDB_API_KEY', 'TMDB_KEY', 'TMDB_V3_API_KEY', 'TMDB_APIKEY', 'TMDB'];
function firstEnvValue(env, names) {
  for (const name of names) {
    const value = env && typeof env[name] === 'string' ? env[name].trim() : '';
    if (value) return value;
  }
  return '';
}
export function getTmdbAuthEnv(env) {
  const token = firstEnvValue(env, TMDB_TOKEN_NAMES);
  const key = firstEnvValue(env, TMDB_KEY_NAMES);
  // Um token v4 (JWT "eyJ...") colado no campo da chave v3 continua valendo como token.
  return {
    TMDB_READ_ACCESS_TOKEN: token || (key.startsWith('eyJ') ? key : ''),
    TMDB_API_KEY: key.startsWith('eyJ') ? '' : key
  };
}
export function withTmdbEnv(env) {
  return { ...env, ...getTmdbAuthEnv(env) };
}
