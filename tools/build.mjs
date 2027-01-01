import { build } from 'esbuild'
import { transformFileAsync } from '@babel/core'
import linker from '@angular/compiler-cli/linker/babel'
import { copyFileSync, mkdirSync, rmSync } from 'node:fs'
const outdir = 'dist/public'
rmSync(outdir, { recursive: true, force: true })
mkdirSync(outdir, { recursive: true })
await build({
  entryNames: '[name]',
  entryPoints: ['dist/compiled/src/web/app.js', 'src/web/app.css'],
  outdir,
  bundle: true,
  minify: true,
  loader: { '.woff2': 'file' },
  target: 'es2022',
  define: { ngDevMode: 'false' },
  plugins: [
    {
      name: 'link',
      setup(ctx) {
        ctx.onLoad({ filter: /@angular\/.*\.mjs$/ }, async ({ path }) => {
          const { code } = await transformFileAsync(path, {
            plugins: [linker],
            configFile: false,
            babelrc: false,
          })
          return { contents: code }
        })
      },
    },
  ],
})
copyFileSync('src/web/index.html', outdir + '/index.html')
copyFileSync('src/web/alerts.js', outdir + '/alerts.js')
