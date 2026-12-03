import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadCore, fixture } from './helpers.js'

const IUF = loadCore()
const { schema, errors } = IUF

test('parses a following page with a cursor', () => {
    const page = schema.parseFriendshipPage(fixture('following_page.json'))
    assert.equal(page.nextMaxId, 'QVFE_synthetic_cursor')
    assert.equal(page.users.length, 2)
    assert.deepEqual(page.users[1], {
        id: '2000000002',
        username: 'bob.example',
        fullName: 'Bob Example',
        isVerified: false,
        isPrivate: true,
    })
})

test('parses the last followers page (numeric pk, no cursor)', () => {
    const page = schema.parseFriendshipPage(fixture('followers_last_page.json'))
    assert.equal(page.nextMaxId, null)
    assert.equal(page.users[0].id, '2000000003')
    assert.equal(page.users[0].isVerified, true)
})

test('detects a renamed users array', () => {
    const json = fixture('following_page.json')
    json.items = json.users
    delete json.users
    assert.throws(() => schema.parseFriendshipPage(json), errors.ApiShapeError)
})

test('detects users without a username', () => {
    const json = fixture('following_page.json')
    delete json.users[0].username
    assert.throws(
        () => schema.parseFriendshipPage(json),
        /users\[0\]\.username/
    )
})
