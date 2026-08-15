import { StrictMode } from 'react'
import { describe, it, expect, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import ActionButton from '../ActionButton'

/**
 * ActionButton's try/finally re-throws the onClick error on purpose (the caller
 * owns reporting). In a real app a parent error boundary or .catch() handles it;
 * in tests the rejection is "unhandled" and Vitest counts it against the run.
 * This helper silences rejections with the expected message for the duration of
 * one test.
 */
function suppressRejection(message) {
    const handler = (e) => {
        if (e?.reason?.message === message) e.preventDefault()
    }
    window.addEventListener('unhandledrejection', handler)
    return () => window.removeEventListener('unhandledrejection', handler)
}

/**
 * The button that shows it is working.
 *
 * Three things have to hold, and the third is the one that was always missing
 * when this was written by hand at each call site: the button must come back to
 * life after a *failed* request, not only a successful one.
 */

/** A promise the test resolves by hand, so "in flight" is a state it controls. */
function deferred() {
    let resolve, reject
    const promise = new Promise((res, rej) => { resolve = res; reject = rej })
    return { promise, resolve, reject }
}

describe('while idle', () => {
    it('shows its label', () => {
        render(<ActionButton onClick={vi.fn()}>Delete</ActionButton>)

        expect(screen.getByRole('button', { name: 'Delete' })).toBeInTheDocument()
    })

    it('is enabled', () => {
        render(<ActionButton onClick={vi.fn()}>Delete</ActionButton>)

        expect(screen.getByRole('button')).toBeEnabled()
    })

    it('is not marked busy', () => {
        render(<ActionButton onClick={vi.fn()}>Delete</ActionButton>)

        expect(screen.getByRole('button')).not.toHaveAttribute('aria-busy')
    })

    it('passes a title through for the hover explanation', () => {
        render(<ActionButton onClick={vi.fn()} title="What this does">Delete</ActionButton>)

        expect(screen.getByRole('button')).toHaveAttribute('title', 'What this does')
    })

    it('respects an externally disabled state', async () => {
        const onClick = vi.fn()
        const user = userEvent.setup()
        render(<ActionButton onClick={onClick} disabled>Delete</ActionButton>)

        await user.click(screen.getByRole('button'))

        expect(onClick).not.toHaveBeenCalled()
    })
})

describe('while the action runs', () => {
    it('shows a spinner', async () => {
        const { promise, resolve } = deferred()
        const user = userEvent.setup()
        render(<ActionButton onClick={() => promise}>Delete</ActionButton>)

        await user.click(screen.getByRole('button'))

        await waitFor(() => {
            expect(screen.getByRole('button').querySelector('.spinner')).toBeInTheDocument()
        })
        resolve()
    })

    it('marks itself busy for assistive technology', async () => {
        const { promise, resolve } = deferred()
        const user = userEvent.setup()
        render(<ActionButton onClick={() => promise}>Delete</ActionButton>)

        await user.click(screen.getByRole('button'))

        await waitFor(() => expect(screen.getByRole('button')).toHaveAttribute('aria-busy', 'true'))
        resolve()
    })

    it('announces what is happening', async () => {
        const { promise, resolve } = deferred()
        const user = userEvent.setup()
        render(
            <ActionButton onClick={() => promise} pendingLabel="Closing the alert">
                They&rsquo;re safe now
            </ActionButton>
        )

        await user.click(screen.getByRole('button'))

        await waitFor(() => expect(screen.getByText('Closing the alert')).toBeInTheDocument())
        resolve()
    })

    // A control that shrinks to a spinner moves everything beside it, and a
    // caretaker mid-tap lands on whatever slid into its place.
    it('keeps its label in the layout so nothing beside it moves', async () => {
        const { promise, resolve } = deferred()
        const user = userEvent.setup()
        render(<ActionButton onClick={() => promise}>Delete</ActionButton>)
        const before = screen.getByText('Delete')

        await user.click(screen.getByRole('button'))

        await waitFor(() => expect(before).not.toBeVisible())
        // Hidden, but still in the document occupying its space.
        expect(before).toBeInTheDocument()
        resolve()
    })

    it('cannot be pressed a second time', async () => {
        const { promise, resolve } = deferred()
        const onClick = vi.fn(() => promise)
        const user = userEvent.setup()
        render(<ActionButton onClick={onClick}>Delete</ActionButton>)

        await user.click(screen.getByRole('button'))
        await user.click(screen.getByRole('button'))
        await user.click(screen.getByRole('button'))

        // Acknowledging an alert twice, or recording a dose twice, is worse
        // than doing nothing.
        expect(onClick).toHaveBeenCalledTimes(1)
        resolve()
    })
})

describe('once the action finishes', () => {
    it('returns to its label after success', async () => {
        const user = userEvent.setup()
        render(<ActionButton onClick={async () => {}}>Delete</ActionButton>)

        await user.click(screen.getByRole('button'))

        await waitFor(() => expect(screen.getByText('Delete')).toBeVisible())
        expect(screen.getByRole('button')).toBeEnabled()
    })

    // The one that was always missed. A failed request used to leave the button
    // disabled forever, so the only way to retry was to reload the page.
    it('returns to its label after a failure', async () => {
        const cleanup = suppressRejection('network down')
        const user = userEvent.setup()
        const onClick = vi.fn(async () => { throw new Error('network down') })
        render(<ActionButton onClick={onClick}>Delete</ActionButton>)

        await user.click(screen.getByRole('button'))

        await waitFor(() => expect(screen.getByRole('button')).toBeEnabled())
        expect(screen.getByText('Delete')).toBeVisible()
        cleanup()
    })

    it('can be pressed again after a failure', async () => {
        const cleanup = suppressRejection('network down')
        const user = userEvent.setup()
        const onClick = vi.fn(async () => { throw new Error('network down') })
        render(<ActionButton onClick={onClick}>Delete</ActionButton>)

        await user.click(screen.getByRole('button'))
        await waitFor(() => expect(screen.getByRole('button')).toBeEnabled())
        await user.click(screen.getByRole('button'))

        expect(onClick).toHaveBeenCalledTimes(2)
        cleanup()
    })

    it('does not swallow the error from the caller', async () => {
        // The caller reports the failure to the user; this only owns the
        // button's own state.
        const user = userEvent.setup()
        const seen = []
        const onClick = async () => {
            try {
                throw new Error('network down')
            } catch (err) {
                seen.push(err.message)
            }
        }
        render(<ActionButton onClick={onClick}>Delete</ActionButton>)

        await user.click(screen.getByRole('button'))

        await waitFor(() => expect(seen).toEqual(['network down']))
    })
})

describe('edge cases', () => {
    it('works with a synchronous handler', async () => {
        const onClick = vi.fn()
        const user = userEvent.setup()
        render(<ActionButton onClick={onClick}>Delete</ActionButton>)

        await user.click(screen.getByRole('button'))

        expect(onClick).toHaveBeenCalledTimes(1)
        await waitFor(() => expect(screen.getByRole('button')).toBeEnabled())
    })

    it('does nothing without a handler', async () => {
        const user = userEvent.setup()
        render(<ActionButton>Delete</ActionButton>)

        await user.click(screen.getByRole('button'))

        await waitFor(() => expect(screen.getByRole('button')).toBeEnabled())
    })

    // A row can be removed while its request is still in flight.
    it('does not update state after being unmounted', async () => {
        const { promise, resolve } = deferred()
        const user = userEvent.setup()
        const errors = []
        const originalError = console.error
        console.error = (...args) => errors.push(args.join(' '))

        const { unmount } = render(<ActionButton onClick={() => promise}>Delete</ActionButton>)
        await user.click(screen.getByRole('button'))
        unmount()
        resolve()
        await promise

        console.error = originalError
        expect(errors.filter(e => /unmounted|not wrapped in act/i.test(e))).toEqual([])
    })

    // The app runs inside StrictMode, which invokes effects mount → cleanup →
    // mount. A mounted-flag that is only cleared on cleanup ends up false
    // forever, and the button never comes back from its spinner. This suite
    // renders without StrictMode by default, so the bug shipped past it once —
    // these cover the real arrangement.
    describe('under StrictMode, as the app actually runs', () => {
        const inStrictMode = (ui) => render(<StrictMode>{ui}</StrictMode>)

        it('returns to its label after success', async () => {
            const user = userEvent.setup()
            inStrictMode(<ActionButton onClick={async () => {}}>Delete</ActionButton>)

            await user.click(screen.getByRole('button'))

            await waitFor(() => expect(screen.getByRole('button')).toBeEnabled())
        })

        it('returns to its label after a failure', async () => {
            const cleanup = suppressRejection('network down')
            const user = userEvent.setup()
            const onClick = async () => { throw new Error('network down') }
            inStrictMode(<ActionButton onClick={onClick}>Delete</ActionButton>)

            await user.click(screen.getByRole('button'))

            await waitFor(() => expect(screen.getByRole('button')).toBeEnabled())
            expect(screen.getByRole('button')).not.toHaveAttribute('aria-busy')
            cleanup()
        })

        it('can be pressed again afterwards', async () => {
            const user = userEvent.setup()
            const onClick = vi.fn(async () => {})
            inStrictMode(<ActionButton onClick={onClick}>Delete</ActionButton>)

            await user.click(screen.getByRole('button'))
            await waitFor(() => expect(screen.getByRole('button')).toBeEnabled())
            await user.click(screen.getByRole('button'))

            expect(onClick).toHaveBeenCalledTimes(2)
        })
    })

    it('uses the light spinner on a dark button', async () => {
        const { promise, resolve } = deferred()
        const user = userEvent.setup()
        render(
            <ActionButton onClick={() => promise} className="btn btn--primary btn--sm">
                Save
            </ActionButton>
        )

        await user.click(screen.getByRole('button'))

        await waitFor(() => {
            expect(screen.getByRole('button').querySelector('.spinner--onDark')).toBeInTheDocument()
        })
        resolve()
    })
})
