;(function (IUF) {
    'use strict'

    class IufError extends Error {
        constructor(message, { code, cause, details } = {}) {
            super(message, cause ? { cause } : undefined)
            this.name = this.constructor.name
            this.code = code || 'UNKNOWN'
            this.details = details
        }
    }

    class RateLimitError extends IufError {
        constructor(message = 'Instagram asked to slow down.', opts = {}) {
            super(message, { code: 'RATE_LIMITED', ...opts })
        }
    }

    class TransientError extends IufError {
        constructor(
            message = 'Temporary network or server problem.',
            opts = {}
        ) {
            super(message, { code: 'TRANSIENT', ...opts })
        }
    }

    class AuthError extends IufError {
        constructor(
            message = 'You are not logged in to Instagram in this browser.',
            opts = {}
        ) {
            super(message, { code: 'NOT_LOGGED_IN', ...opts })
        }
    }

    class CheckpointError extends IufError {
        constructor(
            message = 'Instagram wants you to confirm your account. Open instagram.com, complete the check, then try again later.',
            opts = {}
        ) {
            super(message, { code: 'CHECKPOINT', ...opts })
        }
    }

    // "Try Again Later" / feedback_required: retrying soon extends the block.
    class BlockedError extends IufError {
        constructor(
            message = 'Instagram has temporarily blocked these requests for your account. Wait at least a few hours, better until tomorrow, before scanning again.',
            opts = {}
        ) {
            super(message, { code: 'BLOCKED', ...opts })
        }
    }

    class NotFoundError extends IufError {
        constructor(message = 'Account not found.', opts = {}) {
            super(message, { code: 'NOT_FOUND', ...opts })
        }
    }

    class ApiShapeError extends IufError {
        constructor(message, opts = {}) {
            super(`Unexpected Instagram response: ${message}`, {
                code: 'API_CHANGED',
                ...opts,
            })
        }
    }

    class ApiError extends IufError {
        constructor(message = 'Instagram returned an error.', opts = {}) {
            super(message, { code: 'API_ERROR', ...opts })
        }
    }

    class CancelledError extends IufError {
        constructor(message = 'Scan cancelled.', opts = {}) {
            super(message, { code: 'CANCELLED', ...opts })
        }
    }

    function isRetryable(err) {
        return err instanceof RateLimitError || err instanceof TransientError
    }

    IUF.errors = {
        IufError,
        RateLimitError,
        TransientError,
        AuthError,
        CheckpointError,
        BlockedError,
        NotFoundError,
        ApiShapeError,
        ApiError,
        CancelledError,
        isRetryable,
    }
})((globalThis.IUF ??= {}))
