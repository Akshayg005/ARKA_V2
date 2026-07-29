/**
 * Client for the FastAPI inference service.
 *
 * The ML service holds no auth of its own and binds 0.0.0.0, so anything that
 * can reach the port can burn GPU/CPU on it. A shared secret sent on every
 * call lets the service reject traffic that did not come from this backend.
 * Set ML_SERVICE_TOKEN to the same value on both sides.
 */
const axios = require('axios');
const FormData = require('form-data');

const ML_SERVICE_URL = process.env.ML_SERVICE_URL || 'http://localhost:8000';
const ML_SERVICE_TOKEN = process.env.ML_SERVICE_TOKEN || '';

function authHeaders() {
    return ML_SERVICE_TOKEN ? { 'X-ML-Service-Token': ML_SERVICE_TOKEN } : {};
}

/**
 * Build a multipart body for an in-memory file from multer.
 * The filename is normalised — the ML service writes it to disk, so a name
 * carrying path separators must never reach it.
 */
function buildForm(file, fallbackName) {
    const formData = new FormData();
    const safeName = String(file.originalname || fallbackName)
        .replace(/[^\w.\-]/g, '_')
        .slice(-100) || fallbackName;

    formData.append('file', file.buffer, {
        filename: safeName,
        contentType: file.mimetype
    });

    return formData;
}

async function post(path, file, fallbackName, timeout) {
    const formData = buildForm(file, fallbackName);

    return axios.post(`${ML_SERVICE_URL}${path}`, formData, {
        headers: { ...formData.getHeaders(), ...authHeaders() },
        timeout,
        maxContentLength: 20 * 1024 * 1024,
        maxBodyLength: 20 * 1024 * 1024
    });
}

const embed = (file, timeout = 60000) => post('/embed', file, 'face.jpg', timeout);
const detectObjects = (file, timeout = 30000) => post('/detect-objects', file, 'image.jpg', timeout);

/**
 * Does this image contain a face?
 *
 * Not the same question as `embed`. That one falls back to embedding the raw
 * image when no detector finds a face, so it always succeeds and can never be
 * used to reject a photo. This asks the detectors directly.
 */
const detectFace = (file, timeout = 20000) => post('/detect-face', file, 'face.jpg', timeout);

module.exports = { embed, detectObjects, detectFace, ML_SERVICE_URL };
