import { useState } from 'react'
import { Copy, Check } from 'lucide-react'

/**
 * The short, speakable account identifier — ARKA-P-K7M2QX.
 *
 * UUIDs cannot be read down a phone line or dictated back, which is exactly
 * what happens when a caretaker is trying to find the right person. This is
 * displayed in a monospace face so the characters stay distinguishable, and
 * copies to the clipboard in one tap.
 */
function PublicId({ value, small = false }) {
    const [copied, setCopied] = useState(false)

    if (!value) return null

    const copy = async () => {
        try {
            await navigator.clipboard.writeText(value)
            setCopied(true)
            setTimeout(() => setCopied(false), 1800)
        } catch {
            // Clipboard blocked (insecure context, or denied) — the code is
            // still on screen to read, so this is not worth surfacing.
        }
    }

    return (
        <button
            type="button"
            onClick={copy}
            className="public-id"
            data-small={small || undefined}
            aria-label={`SmritiSetu ID ${value.split('').join(' ')}. Tap to copy.`}
            title="Copy this ID"
        >
            <span className="public-id__value">{value}</span>
            {copied
                ? <Check size={small ? 12 : 14} aria-hidden="true" />
                : <Copy size={small ? 12 : 14} aria-hidden="true" />}
            <span className="sr-only" role="status">{copied ? 'Copied' : ''}</span>
        </button>
    )
}

export default PublicId
