// Saved passwords and card numbers are kept encrypted with a key the macOS
// Keychain holds (Electron's safeStorage).
const { safeStorage, systemPreferences } = require('electron')
const passwords = require('./passwords')

// The Keychain holds the key; null when it won't give it, or the password was
// encrypted with another one. Passwords are read only as they are needed.
function encrypt(password) {
  try {
    return safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(password).toString('base64') : null
  } catch {
    return null
  }
}
function decrypt(secret) {
  try {
    return safeStorage.decryptString(Buffer.from(secret, 'base64'))
  } catch {
    return null
  }
}

// A saved password for Settings, after Touch ID on a Mac that has it:
// { password } or { error }, or {} when Touch ID was cancelled.
async function readPassword(profile, id) {
  const find = () => profile.passwords.logins.find((login) => login.id === id)
  const login = find()
  if (!login) return {}
  if (systemPreferences.canPromptTouchID?.()) {
    try {
      await systemPreferences.promptTouchID(`show the password for ${passwords.label(login.site)}`)
    } catch {
      return {}
    }
  }
  if (profile.deleted || !find()) return {}
  const password = decrypt(find().secret)
  return password === null ? { error: 'Couldn’t read this password from the Keychain.' } : { password }
}

module.exports = { encrypt, decrypt, readPassword }
