import { useEffect, useRef, useState, useMemo } from 'react'

const GOOGLE_MAPS_API_KEY = import.meta.env.VITE_GOOGLE_MAPS_API_KEY

/**
 * Map styling tuned to the SmritiSetu palette — warm paper, muted ink, no points of
 * interest. A stock Google map next to this typography looks like a screenshot
 * from a different product.
 */
const MAP_STYLE = [
    { elementType: 'geometry', stylers: [{ color: '#EFEBE3' }] },
    { elementType: 'labels.text.fill', stylers: [{ color: '#8B8779' }] },
    { elementType: 'labels.text.stroke', stylers: [{ color: '#F7F5F0' }] },
    { featureType: 'poi', stylers: [{ visibility: 'off' }] },
    { featureType: 'transit', stylers: [{ visibility: 'off' }] },
    { featureType: 'road', elementType: 'geometry', stylers: [{ color: '#FCFBF8' }] },
    { featureType: 'road', elementType: 'labels.text.fill', stylers: [{ color: '#8B8779' }] },
    { featureType: 'road.highway', elementType: 'geometry', stylers: [{ color: '#EAE1D2' }] },
    { featureType: 'landscape.natural', elementType: 'geometry', stylers: [{ color: '#E7E7DE' }] },
    { featureType: 'water', elementType: 'geometry', stylers: [{ color: '#DCDDD6' }] },
    { featureType: 'administrative', elementType: 'geometry.stroke', stylers: [{ color: '#DFDACF' }] }
]

function loadGoogleMapsScript() {
    return new Promise((resolve, reject) => {
        if (window.google?.maps) {
            resolve(window.google.maps)
            return
        }

        const existing = document.getElementById('google-maps-script')
        if (existing) {
            existing.addEventListener('load', () => resolve(window.google.maps))
            existing.addEventListener('error', reject)
            return
        }

        const script = document.createElement('script')
        script.id = 'google-maps-script'
        script.src = `https://maps.googleapis.com/maps/api/js?key=${GOOGLE_MAPS_API_KEY}&libraries=places`
        script.async = true
        script.defer = true
        script.onload = () => resolve(window.google.maps)
        script.onerror = reject
        document.head.appendChild(script)
    })
}

function Placeholder({ style, children }) {
    return (
        <div
            className="muted"
            style={{
                ...style,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 'var(--s3)',
                background: 'var(--paper-sunken)',
                fontSize: 'var(--text-sm)',
                textAlign: 'center',
                padding: 'var(--s5)'
            }}
        >
            {children}
        </div>
    )
}

function GoogleMap({
    center = { lat: 28.6139, lng: 77.2090 },
    zoom = 15,
    markers = [],
    circles = [],
    style = { width: '100%', height: '300px' },
    onMarkerClick,
    onMapClick
}) {
    const mapRef = useRef(null)
    const mapInstanceRef = useRef(null)
    const markersRef = useRef([])
    const circlesRef = useRef([])
    const clickListenerRef = useRef(null)
    // Held in a ref so changing the handler never forces a map rebuild.
    const onMapClickRef = useRef(onMapClick)
    const [isLoaded, setIsLoaded] = useState(false)
    const [error, setError] = useState(null)

    useEffect(() => { onMapClickRef.current = onMapClick }, [onMapClick])

    // Callers build these inline, so a fresh array/object arrives on every
    // render. Without this the marker effect would tear down and rebuild every
    // pin continuously — which also restarts the BOUNCE animation forever.
    const markersKey = JSON.stringify(markers)
    const stableMarkers = useMemo(() => markers, [markersKey]) // eslint-disable-line react-hooks/exhaustive-deps
    const circlesKey = JSON.stringify(circles)
    const stableCircles = useMemo(() => circles, [circlesKey]) // eslint-disable-line react-hooks/exhaustive-deps
    const { lat: centerLat, lng: centerLng } = center
    const stableCenter = useMemo(() => ({ lat: centerLat, lng: centerLng }), [centerLat, centerLng])

    useEffect(() => {
        if (!GOOGLE_MAPS_API_KEY) {
            setError('no-key')
            return
        }

        let cancelled = false
        loadGoogleMapsScript()
            .then(() => { if (!cancelled) setIsLoaded(true) })
            .catch((err) => {
                console.error('Failed to load Google Maps:', err)
                if (!cancelled) setError('failed')
            })

        return () => { cancelled = true }
    }, [])

    useEffect(() => {
        if (!isLoaded || !mapRef.current) return

        const { Map, Marker, InfoWindow, Circle, Animation } = window.google.maps

        if (!mapInstanceRef.current) {
            mapInstanceRef.current = new Map(mapRef.current, {
                center: stableCenter,
                zoom,
                styles: MAP_STYLE,
                mapTypeControl: false,
                streetViewControl: false,
                fullscreenControl: false,
                clickableIcons: false
            })

            // Registered once, reading the latest handler through a ref, so
            // re-renders never stack duplicate listeners on the same map.
            clickListenerRef.current = mapInstanceRef.current.addListener('click', (e) => {
                onMapClickRef.current?.({ lat: e.latLng.lat(), lng: e.latLng.lng() })
            })
        } else {
            mapInstanceRef.current.setCenter(stableCenter)
            mapInstanceRef.current.setZoom(zoom)
        }

        mapInstanceRef.current.setOptions({
            draggableCursor: onMapClickRef.current ? 'crosshair' : undefined
        })

        markersRef.current.forEach(marker => marker.setMap(null))
        markersRef.current = []
        circlesRef.current.forEach(circle => circle.setMap(null))
        circlesRef.current = []

        for (const c of stableCircles) {
            circlesRef.current.push(new Circle({
                map: mapInstanceRef.current,
                center: { lat: c.lat, lng: c.lng },
                radius: c.radius,
                strokeColor: '#A9502F',
                strokeOpacity: 0.85,
                strokeWeight: 1.5,
                fillColor: '#A9502F',
                fillOpacity: 0.10,
                // The circle must not swallow clicks meant for the map, or
                // placing a zone centre inside an existing zone stops working.
                clickable: false
            }))
        }

        stableMarkers.forEach((markerData, index) => {
            const marker = new Marker({
                position: { lat: markerData.lat, lng: markerData.lng },
                map: mapInstanceRef.current,
                title: markerData.title || `Location ${index + 1}`,
                icon: markerData.icon || undefined,
                animation: markerData.animate ? Animation.BOUNCE : undefined
            })

            if (markerData.info || markerData.title) {
                const infoWindow = new InfoWindow({
                    content: `<div style="padding:4px 2px;font-family:'Instrument Sans',sans-serif;min-width:150px">
                        <strong style="font-size:14px">${markerData.title || 'Location'}</strong>
                        ${markerData.info ? `<p style="margin:4px 0 0;font-size:12px;color:#56534B">${markerData.info}</p>` : ''}
                    </div>`
                })

                marker.addListener('click', () => {
                    infoWindow.open(mapInstanceRef.current, marker)
                    onMarkerClick?.(markerData, index)
                })
            }

            markersRef.current.push(marker)
        })
    }, [isLoaded, stableCenter, zoom, stableMarkers, stableCircles, onMarkerClick])

    // Tear down overlays and listeners on unmount so the Maps SDK does not
    // retain them (the modal that hosts this map mounts and unmounts freely).
    useEffect(() => () => {
        markersRef.current.forEach(marker => marker.setMap(null))
        markersRef.current = []
        circlesRef.current.forEach(circle => circle.setMap(null))
        circlesRef.current = []
        if (clickListenerRef.current) {
            window.google?.maps?.event?.removeListener(clickListenerRef.current)
            clickListenerRef.current = null
        }
    }, [])

    // Worded for the person reading the screen, not the person who deployed it.
    //
    // A caretaker looking for where their patient is does not know what a
    // VITE_ variable is, and telling them one is missing reads as though
    // something is broken with the patient's location. The important part is
    // that the location itself is fine — only the picture of it is missing —
    // and the setup instruction is left where an administrator will find it.
    if (error === 'no-key') {
        return (
            <Placeholder style={style}>
                The map picture is not set up on this SmritiSetu installation, so the
                location is shown as coordinates below. &ldquo;Get directions&rdquo;
                still works.
                <span className="muted" style={{ display: 'block', marginTop: 'var(--s2)', fontSize: 'var(--text-xs)' }}>
                    Administrator: set VITE_GOOGLE_MAPS_API_KEY to enable the map.
                </span>
            </Placeholder>
        )
    }

    if (error) {
        return (
            <Placeholder style={style}>
                The map could not be loaded. The location below is still correct.
            </Placeholder>
        )
    }

    if (!isLoaded) {
        return <Placeholder style={style}><span className="spinner" /></Placeholder>
    }

    return <div ref={mapRef} style={style} />
}

export default GoogleMap
