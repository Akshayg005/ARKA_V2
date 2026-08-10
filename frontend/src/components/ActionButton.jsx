import { useState, useRef, useEffect, useCallback } from 'react'

/**
 * A button that shows it is working.
 *
 * Every button in SmritiSetu that talks to the network needs the same three things:
 * a spinner while the request is in flight, protection against being pressed
 * twice, and a guarantee that it goes back to normal even when the request
 * fails. Written out by hand at each call site, one of the three was always
 * missing — usually the last one, so a failed action left a button disabled
 * forever.
 *
 * Two details that matter more here than in most apps:
 *
 * The button keeps its size while it spins. A control that shrinks to a
 * spinner and back moves everything beside it, and a caretaker mid-tap on a
 * phone lands on whatever slid into its place. The label is hidden but still
 * occupies its space.
 *
 * The label is not replaced with the word "Loading". Someone who has forgotten
 * what they just pressed gets no help from that; keeping the original words
 * visible under the spinner means the button still answers "what is this?".
 */
function ActionButton({
    onClick,
    children,
    className = 'btn btn--ghost btn--sm',
    disabled = false,
    title,
    type = 'button',
    /** Announced to a screen reader while the action runs. */
    pendingLabel = 'Working',
    ...rest
}) {
    const [pending, setPending] = useState(false)

    // A request that outlives its button — the row it belonged to was removed,
    // the panel closed — must not try to update state that no longer exists.
    //
    // The flag is set on *every* mount, not just cleared on unmount. React
    // StrictMode runs effects mount → cleanup → mount, so a cleanup-only
    // version leaves the ref false forever after that first double-invoke, and
    // the button never returns from its spinner. It looked correct in a unit
    // test — those render without StrictMode — and hung in the real app.
    const mounted = useRef(true)
    useEffect(() => {
        mounted.current = true
        return () => { mounted.current = false }
    }, [])

    const handleClick = useCallback(async (event) => {
        // Ignored rather than queued. A second press during an in-flight
        // request means the user did not see the first one register, and
        // acknowledging an alert twice or recording a dose twice is worse than
        // doing nothing.
        if (pending || disabled) return

        setPending(true)
        try {
            await onClick?.(event)
        } finally {
            // Always, including when onClick threw. The caller owns reporting
            // the error; this only owns getting the button usable again.
            if (mounted.current) setPending(false)
        }
    }, [onClick, pending, disabled])

    const isOnDark = /btn--primary|btn--danger|btn--clay/.test(className)

    return (
        <button
            type={type}
            className={className}
            onClick={handleClick}
            disabled={disabled || pending}
            aria-busy={pending || undefined}
            title={title}
            {...rest}
        >
            {pending && (
                <span
                    className={`spinner${isOnDark ? ' spinner--onDark' : ''}`}
                    style={{
                        position: 'absolute',
                        // Smaller than the standalone spinner so it sits inside
                        // a small button without touching the edges.
                        width: 16,
                        height: 16
                    }}
                    aria-hidden="true"
                />
            )}

            {/* Faded, not hidden.
                `visibility: hidden` would hold the width just as well, but it
                also drops the label out of the accessible name — so a screen
                reader user pressing "They're safe now" would find the button
                had become "Closing the alert" mid-action, with no way to tell
                what it had been. `opacity: 0` keeps the name intact and the
                layout still. */}
            <span
                style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 'var(--s2)',
                    opacity: pending ? 0 : 1
                }}
            >
                {children}
            </span>

            {pending && <span className="sr-only">{pendingLabel}</span>}
        </button>
    )
}

export default ActionButton
