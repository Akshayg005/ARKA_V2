/**
 * Loading placeholders shaped like the content they stand in for.
 *
 * Accessibility note: the bars themselves are decorative and hidden from
 * assistive technology. Each screenful is wrapped in a single live region
 * announcing what is loading, so a screen reader hears "Loading the dashboard"
 * once rather than reading out two dozen meaningless boxes.
 */

function Region({ label, children, className = '', style }) {
    return (
        <div role="status" aria-busy="true" className={className} style={style}>
            <span className="sr-only">{label}</span>
            <div aria-hidden="true">{children}</div>
        </div>
    )
}

/** A single placeholder bar. `w` accepts any CSS width. */
export function Bar({ variant = 'line', w, style, className = '' }) {
    return (
        <span
            className={`skel skel--${variant} ${className}`}
            style={{ display: 'block', ...(w ? { width: w } : null), ...style }}
        />
    )
}

/** A paragraph of `lines` bars, the last one short like real text. */
export function TextLines({ lines = 3 }) {
    return (
        <div className="skel-stack">
            {Array.from({ length: lines }, (_, i) => (
                <Bar key={i} variant="line" className={i === lines - 1 ? 'skel--last' : ''} />
            ))}
        </div>
    )
}

/** The masthead every inner page opens with: eyebrow, big title, subtitle. */
export function MastheadSkeleton() {
    return (
        <div className="masthead">
            <div style={{ flex: 1, maxWidth: '520px' }}>
                <Bar variant="eyebrow" />
                <div style={{ marginTop: 'var(--s5)' }}>
                    <Bar variant="title" w="62%" />
                </div>
                <div style={{ marginTop: 'var(--s4)' }}>
                    <Bar variant="line" w="42%" />
                </div>
            </div>
        </div>
    )
}

/** Card grid — People, and anything else using `.grid--cards`. */
export function CardsSkeleton({ count = 6 }) {
    return (
        <div className="grid grid--cards">
            {Array.from({ length: count }, (_, i) => (
                <article key={i} className="panel" style={{ padding: 'var(--s5)' }}>
                    <div className="row row--top" style={{ gap: 'var(--s4)' }}>
                        <Bar variant="avatar" />
                        <div className="skel-stack" style={{ flex: 1, paddingTop: 'var(--s2)' }}>
                            <Bar variant="line" w="70%" />
                            <Bar variant="line" w="45%" />
                        </div>
                    </div>
                    <div style={{ marginTop: 'var(--s5)' }}>
                        <Bar variant="line" w="55%" />
                    </div>
                </article>
            ))}
        </div>
    )
}

/** Stacked rows — lists of medications, contacts, zones, notes. */
export function RowsSkeleton({ count = 4 }) {
    return (
        <div className="skel-stack" style={{ gap: 'var(--s5)' }}>
            {Array.from({ length: count }, (_, i) => (
                <div
                    key={i}
                    className="row row--between row--top"
                    style={{
                        gap: 'var(--s5)',
                        padding: 'var(--s5) 0',
                        borderBottom: '1px solid var(--rule-faint)'
                    }}
                >
                    <div className="skel-stack" style={{ flex: 1, maxWidth: '380px' }}>
                        <Bar variant="line" w="48%" />
                        <Bar variant="line" w="72%" />
                    </div>
                    <Bar variant="pill" />
                </div>
            ))}
        </div>
    )
}

/** Table body — the dashboard's recognition log. */
export function TableSkeleton({ rows = 5, cols = 4 }) {
    return (
        <div className="panel panel--flush" style={{ padding: 'var(--s5)' }}>
            <div className="skel-stack" style={{ gap: 'var(--s5)' }}>
                {Array.from({ length: rows }, (_, r) => (
                    <div key={r} className="row" style={{ gap: 'var(--s5)' }}>
                        {Array.from({ length: cols }, (_, c) => (
                            <div key={c} style={{ flex: c === 0 ? 1.4 : 1 }}>
                                <Bar variant="line" />
                            </div>
                        ))}
                    </div>
                ))}
            </div>
        </div>
    )
}

/**
 * A whole inner page: masthead plus a body you choose.
 * Used wherever a full-page spinner used to sit.
 */
export function PageSkeleton({ label = 'Loading', children }) {
    return (
        <Region label={label} className="page">
            <div className="shell">
                <MastheadSkeleton />
                {children}
            </div>
        </Region>
    )
}

/** Section-level placeholder for panels inside an already-rendered page. */
export function SectionSkeleton({ label = 'Loading', children }) {
    return (
        <Region label={label} style={{ padding: 'var(--s8) 0' }}>
            {children}
        </Region>
    )
}

export default PageSkeleton
