import { useEffect } from 'react'
import { useLocation } from 'react-router-dom'

/**
 * Scroll behaviour for route changes.
 *
 *  - No hash: jump to the top. A single-page app otherwise keeps the previous
 *    offset, so moving from halfway down the dashboard to a patient screen
 *    lands mid-page with the heading off-screen. Jarring for anyone, genuinely
 *    disorienting for someone already struggling to track where they are.
 *    The jump is instant on purpose — animating a scroll through content that
 *    is being replaced underneath looks broken.
 *
 *  - With a hash: glide to that section once it exists. The target may not be
 *    mounted on the first frame after navigation (the page is still rendering),
 *    so this polls briefly rather than giving up immediately. That is what
 *    makes "What it does" in the header work from /login, not just from /.
 */
function ScrollToTop() {
    const { pathname, hash } = useLocation()

    useEffect(() => {
        const html = document.documentElement

        if (!hash) {
            const previous = html.style.scrollBehavior
            html.style.scrollBehavior = 'auto'
            window.scrollTo(0, 0)
            html.style.scrollBehavior = previous
            return
        }

        const prefersReduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
        const id = decodeURIComponent(hash.slice(1))

        let attempts = 0
        let frame

        const tryScroll = () => {
            const target = document.getElementById(id)
            if (target) {
                target.scrollIntoView({
                    behavior: prefersReduced ? 'auto' : 'smooth',
                    block: 'start'
                })
                return
            }
            // ~1s of frames: enough for a route to finish rendering, short
            // enough that a genuinely missing anchor does not spin forever.
            if (attempts++ < 60) frame = requestAnimationFrame(tryScroll)
        }

        frame = requestAnimationFrame(tryScroll)
        return () => cancelAnimationFrame(frame)
    }, [pathname, hash])

    return null
}

export default ScrollToTop
