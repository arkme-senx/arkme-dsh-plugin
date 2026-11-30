// Run with Electron; validates real Chromium CSS resolution in separate documents.
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const temp = fs.mkdtempSync(require('node:os').tmpdir() + '/arkme-overlay-');
const root = path.resolve(__dirname, '../../..');
const base = fs.readFileSync(path.join(root, 'src/client/arkme-base-theme.css'), 'utf8');
const primitive = path.join(root, 'node_modules/@deepseek-ai/dsh-client-ui-primitives/lib');
// The same early initializer must run before any independent-window branch.
const shell = fs.readFileSync(path.join(root, 'src/client/standalone-shell.tsx'), 'utf8');
assert.match(shell, /import arkmeBaseThemeCss from '.\/arkme-base-theme.css\?inline'/);
const mount = shell.slice(shell.indexOf('function mountStandaloneShell'));
for (const flag of ['arkmeConversation', 'arkmeLongArticle']) {
  assert.ok(mount.indexOf('baseStyle.textContent = STANDALONE_BASE_CSS') < mount.indexOf(`queryFlagEnabled('${flag}')`));
}
let css = process.env.ARKME_TEST_MISSING_OVERLAY === '1' ? base.slice(0, base.indexOf('/* Define aliases')) : base;
for (const name of ['MenuSurface', 'Menu', 'Tooltip', 'HoverCard', 'Modal']) {
  css += fs.readFileSync(path.join(primitive, name + '.module.css'), 'utf8')
    .replace(/\.([a-zA-Z_][\w-]*)/g, (_, cls) => '.' + name + '_' + cls);
}
const content = `<div class="MenuSurface_surface Menu_list" id="menu"><div class="MenuSurface_material" id="material"></div>菜单</div>
<div class="MenuSurface_surface Menu_submenu"><div class="MenuSurface_material" id="submenu"></div>子菜单</div>
<div class="Tooltip_bubble" id="tooltip">提示</div><div class="HoverCard_card" id="hover">卡片</div>
<div class="HoverCard_media" id="media">预览</div><div class="Modal_dialog" id="modal">弹窗</div><div class="Modal_mask" id="mask"></div>`;
app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
  try {
    let count = 0;
    for (const entry of ['web', 'desktop', 'conversation', 'long-article']) {
      const win = new BrowserWindow({ show: false, webPreferences: { contextIsolation: true } });
      const file = path.join(temp, entry + '.html');
      fs.writeFileSync(file, `<style>${css}</style>${content}`);
      await win.loadFile(file);
      for (const dark of [false, true]) {
        const result = await win.webContents.executeJavaScript(`(() => {
          document.body.toggleAttribute('data-ds-dark-theme', ${dark});
          if (${dark}) document.body.setAttribute('data-ds-dark-theme', 'dark');
          const read = id => { const s = getComputedStyle(document.getElementById(id)); return {bg:s.backgroundColor, shadow:s.boxShadow, radius:s.borderRadius}; };
          return { material:read('material'), submenu:read('submenu'), menu:read('menu'), tooltip:read('tooltip'), hover:read('hover'), media:read('media'), modal:read('modal'), mask:getComputedStyle(document.getElementById('mask'),'::after').backgroundColor };
        })()`);
        const surface = dark ? 'rgb(38, 43, 53)' : 'rgb(255, 255, 255)';
        assert.equal(result.material.bg, surface);
        assert.equal(result.submenu.bg, surface);
        for (const id of ['tooltip', 'hover', 'media', 'modal']) assert.match(result[id].bg, /^rgb\(/, id);
        for (const id of ['menu', 'hover', 'media', 'modal']) assert.notEqual(result[id].shadow, 'none', id);
        assert.equal(result.menu.radius, '12px');
        assert.equal(result.tooltip.radius, '6px');
        assert.equal(result.modal.radius, '16px');
        assert.match(result.mask, /^rgba\(0, 0, 0, 0\.(32|56)\)$/);
        count++;
      }
      // Custom appearance variables are placed on body by the appearance store.
      assert.equal(await win.webContents.executeJavaScript(`document.body.style.setProperty('--dsw-alias-bg-layer-3', '#345678'); getComputedStyle(document.getElementById('material')).backgroundColor`), 'rgb(52, 86, 120)');
      win.destroy();
    }
    console.log('PASS: ' + count + ' light/dark document cases + 4 custom theme cases');
    fs.rmSync(temp, { recursive: true, force: true });
    app.exit(0);
  } catch (error) { console.error(error); app.exit(1); }
});
