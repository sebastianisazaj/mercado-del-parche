/*
 * config.js — Configuración pública de la app (no es un secreto).
 * firebaseUrl: dirección de la Firebase Realtime Database para la lista en vivo.
 * Si está vacía, la app funciona solo en cada teléfono.
 * Al cambiarla, actualiza también connect-src en la Content-Security-Policy de index.html.
 */
window.MERCADO_CONFIG = {
  firebaseUrl: 'https://altos-faf57-default-rtdb.firebaseio.com',
};
