/*
 * config.js — Configuración pública de la app (no es un secreto).
 * firebaseUrl: dirección de la Firebase Realtime Database para la lista en vivo.
 * Si está vacía, la app funciona solo en cada teléfono.
 * defaultRoom: código de la lista fija. Con él, el enlace normal de la app entra directo a la lista en vivo
 *   (cualquiera que abra la app puede verla y editarla). Vacío = cada quien activa o recibe un enlace de invitación.
 * Al cambiar firebaseUrl, actualiza también connect-src en la Content-Security-Policy de index.html.
 */
window.MERCADO_CONFIG = {
  firebaseUrl: 'https://altos-faf57-default-rtdb.firebaseio.com',
  defaultRoom: 'zl5zfgnj0rcjhh37f3bpn8',
};
