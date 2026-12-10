import { runVerifiedBackup, sanitizeErrorMessage } from './backupService.js';

async function main() {
  try {
    const result = await runVerifiedBackup({
      tipo: 'auto',
      ejecutadoPor: 'cron_automatico',
    });
    console.log(
      `[NEXORA BACKUP] OK archivo=${result.archivo} bytes=${result.tamano_bytes} sha256=${result.sha256} ubicacion=${result.ubicacion}`
    );
    process.exit(0);
  } catch (err) {
    console.error(`[NEXORA BACKUP] ERROR: ${sanitizeErrorMessage(err)}`);
    process.exit(1);
  }
}

main();
