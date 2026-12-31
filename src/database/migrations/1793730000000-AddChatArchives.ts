import { MigrationInterface, QueryRunner, TableIndex } from 'typeorm';
import { portableTable } from '../portable-table';

/** Archived WhatsApp phone-app chat exports and their messages, per business. */
export class AddChatArchives1793730000000 implements MigrationInterface {
  name = 'AddChatArchives1793730000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    const id = { type: 'varchar', length: '36' } as const;

    if (!(await queryRunner.hasTable('chat_archives'))) {
      await queryRunner.createTable(
        portableTable(queryRunner, {
          name: 'chat_archives',
          columns: [
            { name: 'id', ...id, isPrimary: true, generationStrategy: 'uuid' },
            { name: 'businessId', ...id },
            { name: 'chatName', type: 'varchar', length: '200' },
            { name: 'phone', type: 'varchar', length: '20', isNullable: true },
            { name: 'myName', type: 'varchar', length: '100', isNullable: true },
            { name: 'fileName', type: 'varchar', length: '255' },
            { name: 'messageCount', type: 'integer' },
            { name: 'firstAt', type: 'datetime', isNullable: true },
            { name: 'lastAt', type: 'datetime', isNullable: true },
            { name: 'authors', type: 'text' },
            { name: 'createdAt', type: 'datetime', default: 'CURRENT_TIMESTAMP' },
          ],
        }),
        true,
      );
      await queryRunner.createIndex('chat_archives', new TableIndex({ columnNames: ['businessId'] }));
      await queryRunner.createIndex(
        'chat_archives',
        new TableIndex({ name: 'IDX_chat_archives_business_last', columnNames: ['businessId', 'lastAt'] }),
      );
    }

    if (!(await queryRunner.hasTable('chat_archive_messages'))) {
      await queryRunner.createTable(
        portableTable(queryRunner, {
          name: 'chat_archive_messages',
          columns: [
            { name: 'id', ...id, isPrimary: true, generationStrategy: 'uuid' },
            { name: 'archiveId', ...id },
            { name: 'businessId', ...id },
            { name: 'seq', type: 'integer' },
            { name: 'sentAt', type: 'datetime', isNullable: true },
            { name: 'author', type: 'varchar', length: '100', isNullable: true },
            { name: 'body', type: 'text' },
            { name: 'mediaName', type: 'varchar', length: '255', isNullable: true },
            { name: 'isSystem', type: 'boolean', default: false },
          ],
        }),
        true,
      );
      await queryRunner.createIndex(
        'chat_archive_messages',
        new TableIndex({ name: 'UQ_chat_archive_messages_seq', columnNames: ['archiveId', 'seq'], isUnique: true }),
      );
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropTable('chat_archive_messages', true);
    await queryRunner.dropTable('chat_archives', true);
  }
}
