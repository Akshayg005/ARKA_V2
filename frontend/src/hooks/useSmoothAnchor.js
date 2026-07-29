import { useEffect } from 'react'

/**
 * Makes same-page `#anchor` links glide instead of jumping.
 *
 * `scroll-behavior: smooth` in CSS covers most of this, but React Router
 * intercepts clicks on `<a href="#...">` inconsistently and the CSS rule does
 * nothing for a hash that is already in the URL. Handling the click directly
 * also lets us move keyboard focus to the destination, which a plain smooth
 * scroll silently skips — the page moves but the tab order does not.
 */
export function useSmoothAnchor() {
    useEffect(() => {
        const prefersReduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches

        const onClick = (event) => {
            // Let modified clicks (new tab, download, etc.) behave normally.
            if (event.defaultPrevented || event.button !== 0) return
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return

            const link = event.target.closest?.('a[href^="#"]')
            if (!link) return

            const id = decodeURIComponent(link.getAttribute('href').slice(1))
            if (!id) return

            const target = document.getElementById(id)
            if (!target) return

            event.preventDefault()

            target.scrollIntoView({
                behavior: prefersReduced ? 'auto' : 'smooth',
                block: 'start'
            })

            // Move focus without a second jump, so keyboard and screen-reader
            // users land where the sighted user is now looking.
            const hadTabIndex = target.hasAttribute('tabindex')
            if (!hadTabIndex) target.setAttribute('tabindex', '-1')
            target.focus({ preventScroll: true })
            if (!hadTabIndex) {
                target.addEventListener('blur', () => target.removeAttribute('tabindex'), { once: true })
            }

            // Keep the URL shareable without triggering the browser's own jump.
            window.history.replaceState(null, '', `#${id}`)
        }

        document.addEventListener('click', onClick)
        return () => document.removeEventListener('click', onClick)
    }, [])
}
