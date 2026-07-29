const { validate: isUuid } = require('uuid');

async function isAssignedCaretaker(supabaseAdmin, caretakerId, patientId) {
    if (!isUuid(patientId)) return false;

    const { data, error } = await supabaseAdmin
        .from('care_relationships')
        .select('patient_id')
        .eq('patient_id', patientId)
        .eq('caretaker_id', caretakerId)
        .single();

    return !error && !!data;
}

async function getOwnedPerson(supabaseAdmin, caretakerId, personId) {
    if (!isUuid(personId)) return null;

    const { data: person, error } = await supabaseAdmin
        .from('people')
        .select('id, patient_id')
        .eq('id', personId)
        .single();

    if (error || !person) return null;

    return (await isAssignedCaretaker(supabaseAdmin, caretakerId, person.patient_id))
        ? person
        : null;
}

function getPatientIdFromStoragePath(path) {
    if (typeof path !== 'string') return null;

    const [patientId, filename, ...remaining] = path.split('/');
    if (!patientId || !filename || remaining.length > 0 || !isUuid(patientId)) {
        return null;
    }

    return patientId;
}

async function canAccessStoragePath(supabaseAdmin, user, path) {
    const patientId = getPatientIdFromStoragePath(path);
    if (!patientId) return false;

    if (user.role === 'patient') return user.id === patientId;
    if (user.role === 'caretaker') {
        return isAssignedCaretaker(supabaseAdmin, user.id, patientId);
    }

    return false;
}

module.exports = {
    isAssignedCaretaker,
    getOwnedPerson,
    getPatientIdFromStoragePath,
    canAccessStoragePath
};
