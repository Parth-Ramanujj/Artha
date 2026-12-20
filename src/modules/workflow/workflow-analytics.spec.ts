import { DataSource } from 'typeorm';
import { WorkflowAnalyticsController } from './workflow-analytics.controller';
import { WorkflowService } from './workflow.service';
import { WorkflowDefinition } from './entities/workflow-definition.entity';
import { RunStatus, WorkflowRun } from './entities/workflow-run.entity';

describe('workflow analytics scope', () => {
  let ds: DataSource;
  let controller: WorkflowAnalyticsController;
  const ids: Record<string, string> = {};

  beforeAll(async () => {
    ds = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      synchronize: true,
      entities: [WorkflowDefinition, WorkflowRun],
    });
    await ds.initialize();
    const defs = ds.getRepository(WorkflowDefinition);
    const runs = ds.getRepository(WorkflowRun);
    for (const businessId of ['biz-a', 'biz-b']) {
      const wf = await defs.save(
        defs.create({ businessId, name: businessId, slug: businessId, description: '', definition: {} as never }),
      );
      ids[businessId] = wf.id;
      for (const sessionId of ['n1', 'n2'])
        await runs.save(
          runs.create({ workflowId: wf.id, businessId, sessionId, workflowVersion: 1, status: RunStatus.COMPLETED }),
        );
    }
    controller = new WorkflowAnalyticsController(new WorkflowService(defs, runs, {} as never));
  });
  afterAll(() => ds.destroy());

  it("shows the owner's key (no business) every workflow, like the workflow list", async () => {
    expect(await controller.getSummary({})).toMatchObject({ totalWorkflows: 2, totalRuns: 4, completedRuns: 4 });
    expect(await controller.getPathStats({}, ids['biz-a'])).toMatchObject({ workflowName: 'biz-a', totalRuns: 2 });
  });

  it('shows a customer only its own', async () => {
    const me = { businessId: 'biz-a' };
    expect(await controller.getSummary(me)).toMatchObject({ totalWorkflows: 1, totalRuns: 2 });
    expect(await controller.getPathStats(me, ids['biz-a'])).toMatchObject({ totalRuns: 2 });
    await expect(controller.getPathStats(me, ids['biz-b'])).rejects.toThrow('Workflow not found');
  });

  it('shows a key limited to one number only the runs of that number', async () => {
    const limited = { businessId: 'biz-a', allowedSessions: ['n1'], numberLimit: ['n1'] };
    expect(await controller.getSummary(limited)).toMatchObject({ totalWorkflows: 1, totalRuns: 1 });
    expect(await controller.getPathStats(limited, ids['biz-a'])).toMatchObject({ totalRuns: 1 });
  });
});
