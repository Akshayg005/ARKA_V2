import '@testing-library/jest-dom/vitest'
import { cleanup } from '@testing-library/react'
import { afterEach, beforeEach, vi } from 'vitest'

/**
 * Browser APIs jsdom does not implement.
 *
 * SmritiSetu leans on the hardware side of the browser more than most apps do —
 * camera, microphone, geolocation, speech synthesis and recognition are all
 * load-bearing features, not progressive enhancements. jsdom provides none of
 * them, so without stubs a component test fails on a missing global long before
 * it reaches the behaviour under test.
 *
 * Everything here is a *minimal* stand-in: enough shape for the code to run,
 * and a vi.fn() wherever a test might want to assert a call or drive a callback.
 */

class MockMediaStreamTrack {
    constructor() {
        this.kind = 'video'
        this.readyState = 'live'
        this.stop = vi.fn(() => { this.readyState = 'ended' })
    }
}

class MockMediaStream {
    constructor(tracks = [new MockMediaStreamTrack()]) {
        this._tracks = tracks
    }
    getTracks() { return this._tracks }
    getVideoTracks() { return this._tracks.filter(t => t.kind === 'video') }
    getAudioTracks() { return this._tracks.filter(t => t.kind === 'audio') }
}

/** Speech recognition, driveable from a test via the instances array. */
class MockSpeechRecognition {
    constructor() {
        this.continuous = false
        this.interimResults = false
        this.lang = 'en-US'
        this.start = vi.fn()
        this.stop = vi.fn()
        this.abort = vi.fn()
        MockSpeechRecognition.instances.push(this)
    }

    /** Fire a recognition result as the browser would. */
    emitResult(transcript, isFinal = true) {
        this.onresult?.({
            resultIndex: 0,
            results: Object.assign(
                [Object.assign([{ transcript, confidence: 0.9 }], { isFinal })],
                { length: 1 }
            )
        })
    }
}
MockSpeechRecognition.instances = []

function installGlobals() {
    // Media capture
    Object.defineProperty(globalThis.navigator, 'mediaDevices', {
        configurable: true,
        writable: true,
        value: {
            getUserMedia: vi.fn(async () => new MockMediaStream()),
            enumerateDevices: vi.fn(async () => [])
        }
    })

    // Geolocation. Resolves to a fixed point so location assertions are stable.
    Object.defineProperty(globalThis.navigator, 'geolocation', {
        configurable: true,
        writable: true,
        value: {
            getCurrentPosition: vi.fn(success =>
                success({
                    coords: { latitude: 19.0596, longitude: 72.8295, accuracy: 10 },
                    timestamp: Date.now()
                })
            ),
            watchPosition: vi.fn(success => {
                success({
                    coords: { latitude: 19.0596, longitude: 72.8295, accuracy: 10 },
                    timestamp: Date.now()
                })
                return 1
            }),
            clearWatch: vi.fn()
        }
    })

    // Speech synthesis
    globalThis.speechSynthesis = {
        speak: vi.fn(),
        cancel: vi.fn(),
        pause: vi.fn(),
        resume: vi.fn(),
        getVoices: vi.fn(() => []),
        speaking: false,
        paused: false
    }
    globalThis.SpeechSynthesisUtterance = class {
        constructor(text) {
            this.text = text
            this.lang = 'en-US'
            this.rate = 1
            this.pitch = 1
        }
    }

    // Speech recognition
    MockSpeechRecognition.instances = []
    globalThis.SpeechRecognition = MockSpeechRecognition
    globalThis.webkitSpeechRecognition = MockSpeechRecognition

    // Layout and motion APIs
    globalThis.matchMedia = vi.fn(query => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn()
    }))
    globalThis.scrollTo = vi.fn()
    Element.prototype.scrollIntoView = vi.fn()

    globalThis.IntersectionObserver = class {
        observe = vi.fn()
        unobserve = vi.fn()
        disconnect = vi.fn()
        takeRecords = vi.fn(() => [])
    }
    globalThis.ResizeObserver = class {
        observe = vi.fn()
        unobserve = vi.fn()
        disconnect = vi.fn()
    }

    // Media recording, used when a caretaker records a voice memory.
    globalThis.MediaRecorder = class {
        constructor(stream) {
            this.stream = stream
            this.state = 'inactive'
            this.start = vi.fn(() => { this.state = 'recording' })
            this.stop = vi.fn(() => {
                this.state = 'inactive'
                this.ondataavailable?.({ data: new Blob(['audio'], { type: 'audio/webm' }) })
                this.onstop?.()
            })
            this.pause = vi.fn()
            this.resume = vi.fn()
        }
        static isTypeSupported() { return true }
    }

    // Object URLs, used to preview a captured photo before upload.
    globalThis.URL.createObjectURL = vi.fn(() => 'blob:mock/preview')
    globalThis.URL.revokeObjectURL = vi.fn()

    // Canvas capture. jsdom's canvas has no 2d context, and the camera hook
    // draws a frame to one before turning it into a blob.
    HTMLCanvasElement.prototype.getContext = vi.fn(() => ({
        drawImage: vi.fn(),
        clearRect: vi.fn(),
        fillRect: vi.fn(),
        getImageData: vi.fn(() => ({ data: new Uint8ClampedArray(4) })),
        putImageData: vi.fn()
    }))
    HTMLCanvasElement.prototype.toBlob = vi.fn(callback => {
        callback(new Blob(['image-bytes'], { type: 'image/jpeg' }))
    })
    HTMLCanvasElement.prototype.toDataURL = vi.fn(() => 'data:image/jpeg;base64,AAAA')

    // HTMLMediaElement.play is not implemented in jsdom and throws.
    HTMLMediaElement.prototype.play = vi.fn(async () => {})
    HTMLMediaElement.prototype.pause = vi.fn()
}

beforeEach(() => {
    installGlobals()
    localStorage.clear()
    sessionStorage.clear()
})

afterEach(() => {
    cleanup()
    vi.clearAllMocks()
    vi.unstubAllGlobals()
})

export { MockSpeechRecognition, MockMediaStream, MockMediaStreamTrack }
