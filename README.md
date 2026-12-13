# 🔥 Mercado del Parche

Lista de compras compartida para el paseo, con facturas con foto y cuentas claras al estilo Tricount.
Proyecto personal, sin servidor y sin dependencias: HTML, CSS y JavaScript puro.

## Qué hace

- **Lista**: checklist por categorías. Al marcar algo queda la cara de quien lo compró. Si alguien agrega o cambia un producto, aparece un punto de su color y su nombre.
- **Menú**: el plan de comidas día por día, con el día y la comida actuales resaltados según la hora de Colombia, y qué ingredientes ya se compraron. Se edita desde el teléfono (agregar, cambiar o borrar comidas) y se sincroniza como el resto.
- **Facturas**: valor, quién pagó, entre quiénes se divide y foto del recibo.
- **Cuentas**: balance de cada persona y las transferencias mínimas para quedar a paz y salvo, con las fórmulas a la vista.
- **Grupo**: nombres, íconos y fotos de las personas; enlace para compartir tu versión.

## Las fórmulas

```
parte de una factura = valor ÷ nº de personas que participan
pagó(p)              = suma de las facturas que pagó p
leToca(p)            = suma de sus partes en las facturas donde participa
balance(p)           = pagó(p) − leToca(p) + envió(p) − recibió(p)
```

Liquidación: cada balance se redondea al peso; quien más debe le paga a quien más le deben
`mín(deuda, saldo a favor)` y se repite hasta que todos queden en cero (máximo personas − 1 transferencias).
El código está en [`split.js`](split.js) y las pruebas en [`tests/split.test.js`](tests/split.test.js).

## Dónde viven los datos

Cada teléfono guarda la lista en su navegador (`localStorage`) y las fotos en `IndexedDB`, así que funciona sin conexión.

**Lista en vivo (opcional).** Si `config.js` tiene la dirección de una Firebase Realtime Database, en **Grupo** aparece
"Activar lista en vivo": la lista se sube a una sala con un código aleatorio y se comparte un enlace (`#r=código`).
Todos los que abran ese enlace ven los cambios al instante. La app habla con la API REST de Firebase directamente
(`sync.js`, sin SDK): lee con `EventSource` y escribe solo la entidad que cambió, para que dos personas no se pisen.
Sin señal, los cambios quedan en cola y se envían al volver la conexión.

Si `config.js` además tiene `defaultRoom`, el enlace normal de la app entra directo a esa lista fija, sin invitación.
Ese código queda público en este repositorio, así que cualquiera que encuentre la app puede ver y editar la lista.

No hay inicio de sesión: quien tenga el enlace de la sala puede ver y editar. Reglas de la base de datos:

```json
{ "rules": { "parches": { "$room": { ".read": true, ".write": true } } } }
```

Sin base de datos configurada, se puede compartir una copia con **Grupo → Compartir enlace** (las fotos no viajan).

## Correr y probar

```
python -m http.server 3210     # abrir http://localhost:3210
node --test tests/split.test.js tests/sync.test.js
```

## Seguridad

- Content-Security-Policy estricta (`default-src 'none'`, sin `unsafe-inline` ni `unsafe-eval`; `blob:` solo para mostrar las fotos locales).
- El DOM se arma con `textContent`, nunca con `innerHTML`; todo dato importado se valida campo por campo.
- Sin secretos ni librerías externas. La única conexión de red es a la base de datos de la lista en vivo, si se configura (`connect-src` en la CSP).

## Uso de IA

Todo el código de este repositorio (`index.html`, `styles.css`, `app.js`, `split.js`, `sync.js`, `config.js`, pruebas y este README)
fue generado con Claude Code (Claude, Anthropic) y debe revisarse como código de un tercero.
