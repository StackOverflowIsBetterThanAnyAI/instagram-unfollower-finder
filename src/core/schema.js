;(function (IUF) {
    'use strict'

    const { ApiShapeError } = IUF.errors

    function isObject(v) {
        return v !== null && typeof v === 'object' && !Array.isArray(v)
    }

    function requireObject(v, path) {
        if (!isObject(v)) {
            throw new ApiShapeError(`${path} is not an object`)
        }
        return v
    }

    function requireString(v, path) {
        if (typeof v !== 'string' || v.length === 0) {
            throw new ApiShapeError(`${path} is not a non-empty string`)
        }
        return v
    }

    function requireId(v, path) {
        if (typeof v === 'number' && Number.isFinite(v)) {
            return String(v)
        }
        if (typeof v === 'string' && /^\d+$/.test(v)) {
            return v
        }
        throw new ApiShapeError(`${path} is not a numeric id`)
    }

    function optionalString(v) {
        return typeof v === 'string' ? v : ''
    }

    function parseFriendshipUser(u, path) {
        requireObject(u, path)
        return {
            id: requireId(u.pk ?? u.pk_id ?? u.id, `${path}.pk`),
            username: requireString(u.username, `${path}.username`),
            fullName: optionalString(u.full_name),
            isVerified: Boolean(u.is_verified),
            isPrivate: Boolean(u.is_private),
        }
    }

    function parseFriendshipPage(json) {
        requireObject(json, 'response')
        if (!Array.isArray(json.users)) {
            throw new ApiShapeError('users is not an array')
        }
        const users = json.users.map((u, i) =>
            parseFriendshipUser(u, `users[${i}]`)
        )
        let nextMaxId = null
        if (
            json.next_max_id !== undefined &&
            json.next_max_id !== null &&
            json.next_max_id !== ''
        ) {
            if (
                typeof json.next_max_id !== 'string' &&
                typeof json.next_max_id !== 'number'
            ) {
                throw new ApiShapeError(
                    'next_max_id is neither a string nor a number'
                )
            }
            nextMaxId = String(json.next_max_id)
        }
        return { users, nextMaxId }
    }

    IUF.schema = { parseFriendshipPage }
})((globalThis.IUF ??= {}))
