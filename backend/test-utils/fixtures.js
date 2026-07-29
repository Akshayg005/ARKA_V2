/**
 * Shared seed data. Ids are fixed so a failing assertion points at a row you
 * can find, rather than at a random uuid that meant something only once.
 */

const CARETAKER_ID = '11111111-1111-4111-8111-111111111111';
const PATIENT_ID = '22222222-2222-4222-8222-222222222222';
const OTHER_CARETAKER_ID = '33333333-3333-4333-8333-333333333333';
const UNASSIGNED_PATIENT_ID = '44444444-4444-4444-8444-444444444444';
const PERSON_ID = '55555555-5555-4555-8555-555555555555';
const ZONE_ID = '66666666-6666-4666-8666-666666666666';

const caretaker = {
    id: CARETAKER_ID,
    email: 'caretaker@example.com',
    role: 'caretaker',
    full_name: 'Cara Taker'
};

const patient = {
    id: PATIENT_ID,
    email: 'patient@example.com',
    role: 'patient',
    full_name: 'Pat Ient',
    public_id: 'ARKA-P-K7M2QX',
    phone: '+44 7700 900000',
    // Fixed rather than relative, so the age the lookup derives from it is a
    // stable number to assert on.
    date_of_birth: '1948-03-14',
    emergency_contact_name: 'Deepa',
    emergency_contact_phone: '+44 7700 900123',
    // Legacy column, retained only because rows predating migration 015 still
    // carry it. Authorization reads care_relationships instead.
    caretaker_id: CARETAKER_ID
};

const otherCaretaker = {
    id: OTHER_CARETAKER_ID,
    email: 'other@example.com',
    role: 'caretaker',
    full_name: 'Otto Ther'
};

const unassignedPatient = {
    id: UNASSIGNED_PATIENT_ID,
    email: 'unassigned@example.com',
    role: 'patient',
    full_name: 'Una Ssigned',
    public_id: 'ARKA-P-R4T8WY',
    caretaker_id: null
};

const person = {
    id: PERSON_ID,
    patient_id: PATIENT_ID,
    name: 'Daughter Deepa',
    relationship: 'Daughter'
};

/**
 * The assignment link.
 *
 * `care_relationships` is the source of truth — migration 015 introduced it to
 * allow several carers per patient, and every authorization check now reads it.
 * `profiles.caretaker_id` is seeded alongside it only because rows predating
 * that migration still carry the column; nothing should be authorising on it.
 */
const careRelationship = {
    id: '99999999-9999-4999-8999-999999999999',
    patient_id: PATIENT_ID,
    caretaker_id: CARETAKER_ID,
    relationship: 'Daughter',
    care_notes: 'Prefers to be called Pat.',
    created_at: '2026-01-01T00:00:00.000Z'
};

/** A fresh copy each call — tests mutate rows, and shared state leaks between them. */
function baseSeed() {
    return {
        profiles: [
            { ...caretaker },
            { ...patient },
            { ...otherCaretaker },
            { ...unassignedPatient }
        ],
        care_relationships: [{ ...careRelationship }],
        activity_events: [],
        people: [{ ...person }],
        safe_zones: [],
        location_history: [],
        geofence_breaches: [],
        sos_alerts: [],
        voice_memories: [],
        medications: [],
        medication_doses: [],
        reminders: [],
        objects: [],
        face_embeddings: []
    };
}

module.exports = {
    CARETAKER_ID,
    PATIENT_ID,
    OTHER_CARETAKER_ID,
    UNASSIGNED_PATIENT_ID,
    PERSON_ID,
    ZONE_ID,
    caretaker,
    patient,
    otherCaretaker,
    unassignedPatient,
    person,
    careRelationship,
    baseSeed
};
