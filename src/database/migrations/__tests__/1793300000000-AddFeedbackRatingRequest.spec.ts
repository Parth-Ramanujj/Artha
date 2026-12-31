import { DataSource } from 'typeorm';
import { AddFeedbackSyncFollowup1786900000000 } from '../1786900000000-AddFeedbackSyncFollowup';
import { AddFeedbackRatingRequest1793300000000 } from '../1793300000000-AddFeedbackRatingRequest';

describe('AddFeedbackRatingRequest migration', () => {
  it('keeps old feedback, allows one rating per question, may run twice, and rolls back', async () => {
    const ds = await new DataSource({ type: 'better-sqlite3', database: ':memory:' }).initialize();
    const runner = ds.createQueryRunner();
    await new AddFeedbackSyncFollowup1786900000000().up(runner);
    const add = (id: string, column = '', value = '') =>
      ds.query(
        `INSERT INTO "feedback" ("id","businessId","conversationId","rating"${column}) VALUES ('${id}','b','c',4${value})`,
      );
    await add('old-1');
    await add('old-2');
    const migration = new AddFeedbackRatingRequest1793300000000();

    await migration.up(runner);
    await migration.up(runner);
    await add('new', ',"ratingRequestId"', `,'q1'`);
    await expect(add('again', ',"ratingRequestId"', `,'q1'`)).rejects.toThrow(/UNIQUE/);
    expect(await ds.query(`SELECT "id", "ratingRequestId" FROM "feedback" ORDER BY "id"`)).toEqual([
      { id: 'new', ratingRequestId: 'q1' },
      { id: 'old-1', ratingRequestId: null },
      { id: 'old-2', ratingRequestId: null },
    ]);

    await migration.down(runner);
    expect(await runner.hasColumn('feedback', 'ratingRequestId')).toBe(false);
    expect(await ds.query(`SELECT COUNT(*) AS n FROM "feedback"`)).toEqual([{ n: 3 }]);
    await runner.release();
    await ds.destroy();
  });
});
