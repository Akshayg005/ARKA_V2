import { useState, useEffect, useCallback, useRef } from 'react'
import { useAuth } from './useAuth'

/**
 * Custom hook for real-time SOS alert notifications.
 * Caretakers subscribe to Supabase Realtime channel for instant SOS alerts.
 * Includes browser notification support and audio alerts.
 */
export function useRealtimeSOS({ onNewAlert, enabled = true } = {}) {
    const { supabase, user, profile } = useAuth()
    const [alerts, setAlerts] = useState([])
    const [connected, setConnected] = useState(false)
    const channelRef = useRef(null)
    const audioRef = useRef(null)

    // Request notification permission on mount
    useEffect(() => {
        if (enabled && profile?.role === 'caretaker' && 'Notification' in window) {
            if (Notification.permission === 'default') {
                Notification.requestPermission()
            }
        }
    }, [enabled, profile?.role])

    // Create audio element for alert sound
    useEffect(() => {
        audioRef.current = new Audio()
        // Use a data URI for a simple alert beep — no external dependency
        audioRef.current.src = 'data:audio/wav;base64,UklGRnoGAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQoGAACBhYqFbF1fdH2FjI+OjYqHhIN/e3Z0cnBwcHJzdXh8gIOGiIqLi4qIhYJ+eXRwbGlnamxvc3h9gYWIiouLioiGg398d3NvbGppa21xdXp/g4eKjIyLi4iGg398d3NvbGppaWxxdXp+g4eKjIyLi4mGhIB8eHRwbWppaWxxdXp+g4eKjIyLi4mHhIB9eHRwbGppaW1xdXl+goaJi4yLi4mHhIF9eXVxbWtqam1xdXl+goaJi4yLi4mHhIF9eXVxbWtqam1xdXl+goaJi4yLi4mHhIF9eXVxbWtqam1xdXl+goaJi4yLi4mHhIF9'

        return () => {
            if (audioRef.current) {
                audioRef.current.pause()
                audioRef.current = null
            }
        }
    }, [])

    const showBrowserNotification = useCallback((alert) => {
        if ('Notification' in window && Notification.permission === 'granted') {
            const notification = new Notification('🚨 SOS Alert — SmritiSetu', {
                body: `${alert.patient_name || 'Patient'} needs help! ${alert.location ? 'Location available.' : 'No location available.'}`,
                icon: '/favicon.ico',
                tag: `sos-${alert.alert_id}`,
                requireInteraction: true
            })

            notification.onclick = () => {
                window.focus()
                notification.close()
            }
        }
    }, [])

    const playAlertSound = useCallback(() => {
        if (audioRef.current) {
            audioRef.current.currentTime = 0
            audioRef.current.play().catch(() => {
                // Autoplay blocked — that's okay
            })
        }
    }, [])

    // Subscribe to Realtime SOS broadcasts
    useEffect(() => {
        if (!enabled || !supabase || !user || profile?.role !== 'caretaker') {
            return
        }

        // Subscribe to broadcast channel
        const channel = supabase
            .channel('sos-alerts')
            .on('broadcast', { event: 'new-sos' }, (payload) => {
                const alert = payload.payload

                // Add to local alerts list
                setAlerts(prev => [alert, ...prev])

                // Show browser notification
                showBrowserNotification(alert)

                // Play alert sound
                playAlertSound()

                // Call external handler
                if (onNewAlert) {
                    onNewAlert(alert)
                }
            })
            .subscribe((status) => {
                setConnected(status === 'SUBSCRIBED')
            })

        channelRef.current = channel

        // Also subscribe to DB changes on sos_alerts table for persistence
        const dbChannel = supabase
            .channel('sos-db-changes')
            .on(
                'postgres_changes',
                {
                    event: 'INSERT',
                    schema: 'public',
                    table: 'sos_alerts'
                },
                (payload) => {
                    const newAlert = payload.new
                    // Only add if we don't already have it from broadcast
                    setAlerts(prev => {
                        if (prev.some(a => a.alert_id === newAlert.id || a.id === newAlert.id)) {
                            return prev
                        }
                        return [{ ...newAlert, alert_id: newAlert.id }, ...prev]
                    })
                }
            )
            .subscribe()

        return () => {
            supabase.removeChannel(channel)
            supabase.removeChannel(dbChannel)
            setConnected(false)
        }
    }, [enabled, supabase, user, profile?.role, onNewAlert, showBrowserNotification, playAlertSound])

    const clearAlert = useCallback((alertId) => {
        setAlerts(prev => prev.filter(a => (a.alert_id || a.id) !== alertId))
    }, [])

    const clearAll = useCallback(() => {
        setAlerts([])
    }, [])

    return {
        alerts,
        connected,
        clearAlert,
        clearAll,
        hasAlerts: alerts.length > 0,
        alertCount: alerts.length
    }
}
