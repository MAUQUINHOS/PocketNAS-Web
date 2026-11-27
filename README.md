# Pocket NAS Web

Interface web do Pocket NAS, extraida e organizada a partir da interface funcional do firmware v2.5.

## Estrutura

- `index.html`: entrada do painel
- `assets/css/style.css`: estilos responsivos
- `assets/js/app.js`: interface e integracao com a API atual do firmware
- `manifest.json`: versao e hashes SHA-256 para o instalador do ESP32

## API esperada

A interface usa as rotas existentes no firmware v2.5: `/api/state`, `/api/login`, `/api/performance`, `/api/alias`, `/api/wipe`, `/api/wipe-all`, `/download`, `/delete`, `/upload-chunk` e `/upload`.

## Publicacao

O firmware deverá baixar `manifest.json` e os arquivos listados usando HTTPS (GitHub raw), validar tamanho e SHA-256 e instalar em uma pasta temporaria no SD antes de ativar a nova versao.

O site é servido pelo Pocket NAS; GitHub Pages é opcional e serve apenas para demonstração, pois as rotas `/api/*` só existem no dispositivo.
