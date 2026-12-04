import esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.join(__dirname, 'dist');

export async function buildAcodePluginZip() {
  fs.mkdirSync(distDir, { recursive: true });

  await esbuild.build({
    entryPoints: [path.join(__dirname, 'src', 'main.ts')],
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: ['es2020'],
    outfile: path.join(distDir, 'main.js'),
    minify: true,
    sourcemap: false,
  });

  // Copy stylesheet to dist/agent.css if esbuild emitted main.css or directly from src/styles
  const emittedCss = path.join(distDir, 'main.css');
  const targetCss = path.join(distDir, 'agent.css');
  if (fs.existsSync(emittedCss)) {
    fs.renameSync(emittedCss, targetCss);
  } else {
    fs.copyFileSync(path.join(__dirname, 'src', 'styles', 'agent.css'), targetCss);
  }

  const pluginJson = JSON.parse(fs.readFileSync(path.join(__dirname, 'plugin.json'), 'utf8'));
  const zip = new JSZip();
  zip.file('plugin.json', fs.readFileSync(path.join(__dirname, 'plugin.json')));
  zip.file('README.md', fs.readFileSync(path.join(__dirname, 'README.md')));
  zip.file('icon.svg', fs.readFileSync(path.join(__dirname, 'icon.svg')));
  zip.file('dist/main.js', fs.readFileSync(path.join(distDir, 'main.js')));
  zip.file('dist/agent.css', fs.readFileSync(targetCss));

  const zipBuffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  const zipName = `code-with-ai-agent-pro-${pluginJson.version}.zip`;
  const zipPath = path.join(distDir, zipName);
  fs.writeFileSync(zipPath, zipBuffer);

  const bundleBytes = fs.statSync(path.join(distDir, 'main.js')).size;
  return { zipPath, zipBuffer, bundleBytes };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  buildAcodePluginZip()
    .then((res) => {
      console.log(`Built Acode plugin package: ${res.zipPath} (bundle: ${res.bundleBytes} bytes)`);
    })
    .catch((err) => {
      console.error('Plugin build failed:', err);
      process.exit(1);
    });
}
