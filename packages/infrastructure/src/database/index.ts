export { openDatabase, IN_MEMORY_DATABASE, type RaagDatabase, type OpenDatabaseOptions } from './open-database.js';
export { runMigrations, MigrationError, type Migration, type MigrationResult, type MigrationErrorCode } from './migration-runner.js';
export { MIGRATIONS } from './migrations.js';
export { applyPendingRestore, inspectBackup, stageRestore, writeBackup, PENDING_RESTORE_FILE, type BackupSummary, type InspectResult, type RestoreOutcome } from './library-backup.js';
export { AUTO_BACKUP_INTERVAL_MS, AUTO_BACKUP_KEEP, autoBackupDue, autoBackupFileName, backupsToPrune, isAutoBackupFileName } from './backup-rotation.js';
