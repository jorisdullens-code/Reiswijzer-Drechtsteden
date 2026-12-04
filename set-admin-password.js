// Stelt het beheerderswachtwoord in voor de pagina "Data bijwerken".
// Gebruik: node set-admin-password.js
// Het wachtwoord zelf wordt nergens opgeslagen: alleen een scrypt-hash komt als ADMIN_PASSWORD_HASH in .env.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const ENV_FILE = path.join(__dirname, '.env');
const MIN_LENGTH = 10;

function askHidden(question) {
  return new Promise((resolve, reject) => {
    const { stdin, stdout } = process;
    if (!stdin.isTTY) return reject(new Error('Voer dit script uit in een terminal (niet via een pipe).'));
    stdout.write(question);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    let value = '';
    const onData = (chunk) => {
      for (const char of chunk) {
        if (char === '\r' || char === '\n') {
          stdin.setRawMode(false); stdin.pause(); stdin.off('data', onData); stdout.write('\n');
          return resolve(value);
        }
        if (char === '\u0003') { stdout.write('\n'); process.exit(130); } // Ctrl+C
        if (char === '\u0008' || char === '\u007f') { if (value) { value = value.slice(0, -1); stdout.write('\b \b'); } continue; }
        value += char;
        stdout.write('*');
      }
    };
    stdin.on('data', onData);
  });
}

async function main() {
  console.log('Beheerderswachtwoord instellen voor Reiswijzer Drechtsteden');
  const password = await askHidden(`Nieuw wachtwoord (minimaal ${MIN_LENGTH} tekens): `);
  if (password.length < MIN_LENGTH) throw new Error(`Het wachtwoord moet minimaal ${MIN_LENGTH} tekens lang zijn.`);
  const repeat = await askHidden('Herhaal het wachtwoord: ');
  if (repeat !== password) throw new Error('De wachtwoorden komen niet overeen. Er is niets gewijzigd.');

  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64);
  const line = `ADMIN_PASSWORD_HASH=scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;

  const current = fs.existsSync(ENV_FILE) ? fs.readFileSync(ENV_FILE, 'utf8') : '';
  const next = /^ADMIN_PASSWORD_HASH=.*$/m.test(current)
    ? current.replace(/^ADMIN_PASSWORD_HASH=.*$/m, line)
    : `${current}${current && !current.endsWith('\n') ? '\n' : ''}${line}\n`;
  fs.writeFileSync(ENV_FILE, next);
  console.log('Klaar. Het wachtwoord is ingesteld. Herstart de server (node server.js) om het te gebruiken.');
  console.log('Ingelogde beheerders blijven 8 uur ingelogd; na een herstart moet iedereen opnieuw inloggen.');
}

main().catch((error) => { console.error(`Fout: ${error.message}`); process.exit(1); });
