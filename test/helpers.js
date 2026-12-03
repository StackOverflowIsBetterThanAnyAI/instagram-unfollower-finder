import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import vm from 'node:vm'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

export const CORE_FILES = [
    'src/core/errors.js',
    'src/core/schema.js',
    'src/core/api.js',
    'src/core/pacing.js',
    'src/core/scan.js',
    'src/core/diff.js',
]

export function loadCore() {
    if (!globalThis.IUF) {
        for (const file of CORE_FILES) {
            vm.runInThisContext(readFileSync(join(root, file), 'utf8'), {
                filename: file,
            })
        }
    }
    return globalThis.IUF
}

export function fixture(name) {
    return JSON.parse(
        readFileSync(join(root, 'test', 'fixtures', name), 'utf8')
    )
}

export function fakeResponse(
    status,
    body,
    { url = 'https://www.instagram.com/api/v1/x', redirected = false } = {}
) {
    const text = typeof body === 'string' ? body : JSON.stringify(body)
    return {
        status,
        ok: status >= 200 && status < 300,
        url,
        redirected,
        text: async () => text,
    }
}

export function makeUsers(prefix, count, startId = 1) {
    return Array.from({ length: count }, (_, i) => ({
        id: String(startId + i),
        username: `${prefix}${startId + i}`,
        fullName: `${prefix} ${startId + i}`,
        isVerified: false,
        isPrivate: false,
    }))
}

export const ZERO_POLICY = Object.freeze({
    minDelayMs: 0,
    maxDelayMs: 0,
    burstSize: 0,
    burstPauseMinMs: 0,
    burstPauseMaxMs: 0,
    backoffMs: [10, 20],
    maxRequests: 500,
})
