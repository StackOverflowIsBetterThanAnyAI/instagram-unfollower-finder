// Catches a broken extension before Chrome does.
import { readFileSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join, resolve } from 'node:path'
import { CORE_FILES } from '../test/helpers.js'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const problems = []
const fail = (msg) => problems.push(msg)
const exists = (rel) => existsSync(join(root, rel))

const manifest = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8'))

if (manifest.manifest_version !== 3) {
    fail('manifest_version must be 3')
}
if (!manifest.action) {
    fail('manifest needs an "action" key for chrome.action.onClicked')
}
if (!exists(manifest.background?.service_worker || '')) {
    fail('background.service_worker file is missing')
}

function pngSize(rel) {
    const buf = readFileSync(join(root, rel))
    if (buf.readUInt32BE(0) !== 0x89504e47) {
        return null
    }
    return [buf.readUInt32BE(16), buf.readUInt32BE(20)]
}

for (const icons of [manifest.icons, manifest.action?.default_icon]) {
    for (const [size, rel] of Object.entries(icons || {})) {
        if (!exists(rel)) {
            fail(`icon ${rel} is missing`)
            continue
        }
        const dims = pngSize(rel)
        if (!dims || dims[0] !== Number(size) || dims[1] !== Number(size)) {
            fail(
                `icon ${rel} should be a ${size}x${size} PNG, got ${dims ? dims.join('x') : 'not a PNG'}`
            )
        }
    }
}

const htmlRel = 'src/dashboard/dashboard.html'
const html = readFileSync(join(root, htmlRel), 'utf8')
const refs = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map((m) => m[1])
for (const ref of refs) {
    const rel = resolve(join(root, dirname(htmlRel)), ref)
    if (!existsSync(rel)) {
        fail(`${htmlRel} references missing file ${ref}`)
    }
}
if (/<script(?![^>]*\bsrc=)[^>]*>/i.test(html)) {
    fail(`${htmlRel} has an inline <script>, which MV3 blocks`)
}
if (/\son[a-z]+="/i.test(html)) {
    fail(`${htmlRel} has an inline event handler, which MV3 blocks`)
}

const coreInHtml = [...html.matchAll(/src="\.\.\/core\/([^"]+)"/g)].map(
    (m) => `src/core/${m[1]}`
)
if (coreInHtml.join() !== CORE_FILES.join()) {
    fail(
        `core script order differs between dashboard.html (${coreInHtml.join(', ')}) and test/helpers.js`
    )
}

const dashJs = readFileSync(join(root, 'src/dashboard/dashboard.js'), 'utf8')
const injected = dashJs.match(/CONTENT_SCRIPT_FILES\s*=\s*\[([^\]]*)\]/)
if (!injected) {
    fail('CONTENT_SCRIPT_FILES not found in dashboard.js')
} else {
    for (const m of injected[1].matchAll(/'([^']+)'/g)) {
        if (!exists(m[1])) {
            fail(`injected content script ${m[1]} is missing`)
        }
    }
}

if (problems.length) {
    for (const p of problems) {
        console.error(`✗ ${p}`)
    }
    process.exit(1)
}
console.log('extension structure looks good')
