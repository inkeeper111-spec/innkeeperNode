import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import dayjs from 'dayjs';
import request from 'supertest';
import app from '../app.js';
import {
  GlobalConfiguration,
  StaffTaxConfig,
  StaffSalary,
  StaffProfile
} from '../models/index.js';
import { seedDatabase } from '../utils/seeder.js';
import { setup, teardown } from './setup.js';

let adminToken = '';
let employeeToken = '';
let hotelId = '';
let staffProfileId = '';
let staffUserId = '';

const auth = (token) => ({ Authorization: `Bearer ${token}` });
const monthYear = dayjs().subtract(1, 'month').format('YYYY-MM');

beforeAll(async () => {
  await setup();
  await seedDatabase();

  const [adminLogin, employeeLogin] = await Promise.all([
    request(app).post('/api/v1/auth/login').send({
      email: 'admin@grandregal.com',
      password: 'HotelPassword123!'
    }),
    request(app).post('/api/v1/auth/login').send({
      email: 'reception@grandregal.com',
      password: 'StaffPassword123!'
    })
  ]);

  adminToken = adminLogin.body.data.accessToken;
  employeeToken = employeeLogin.body.data.accessToken;
  hotelId = adminLogin.body.data.user.hotelId;
  staffUserId = employeeLogin.body.data.user._id || employeeLogin.body.data.user.id;

  const profile = await StaffProfile.findOne({ hotelId, userId: staffUserId });
  staffProfileId = String(profile._id);
  await StaffProfile.updateMany(
    { hotelId },
    { joiningDate: dayjs('2024-01-01').toDate() }
  );

  await GlobalConfiguration.findOneAndUpdate(
    { hotelId },
    {
      hotelId,
      attendanceCutoffDay: 31,
      payrollCutoffDay: 31,
      approvalRequired: true,
      defaultOvertimeRate: 150,
      workingDaysPerMonth: 0,
      weeklyOffDays: ['SUNDAY']
    },
    { upsert: true }
  );

  await StaffTaxConfig.findOneAndUpdate(
    { hotelId },
    {
      hotelId,
      pfPercent: 12,
      pfActive: true,
      esiPercent: 0.75,
      esiActive: true,
      basicPercent: 0,
      professionTax: { mode: 'FIXED', fixedAmount: 200 }
    },
    { upsert: true }
  );

  await StaffProfile.updateMany(
    { hotelId, _id: { $ne: staffProfileId } },
    { status: 'inactive' }
  );

  await StaffSalary.findOneAndUpdate(
    { hotelId, staffId: staffProfileId, effectiveFrom: new Date(0) },
    {
      hotelId,
      staffId: staffProfileId,
      userId: staffUserId,
      wages: 'M',
      salary: 30000,
      basic: 18000,
      allowances: 5000,
      overtimeRate: 200,
      earnings: [
        { type: 'HRA', amount: 4000 },
        { type: 'transport', amount: 1600 },
        { type: 'bonus', amount: 1000 }
      ],
      deductions: [{ type: 'Uniform', amount: 200 }],
      bank: {
        accountName: 'Liam Gallagher',
        accountNo: '12345678901',
        IFSC: 'SBIN0001234'
      },
      pfEligible: 'Y',
      esiEligible: 'N',
      isActive: true,
      effectiveFrom: new Date(0)
    },
    { upsert: true, new: true }
  );
});

afterAll(async () => {
  await teardown();
});

describe('Payroll workflow', () => {
  it('requires monthYear to generate payroll', async () => {
    const res = await request(app)
      .post('/api/v1/payroll/run')
      .set(auth(adminToken))
      .send({});
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/monthYear/i);
  });

  it('submit / approve / process / pay happy path', async () => {
    const gen = await request(app)
      .post('/api/v1/payroll/run')
      .set(auth(adminToken))
      .send({ monthYear, forceRegenerate: true });
    if (gen.status !== 200) console.error('GEN FAIL', gen.status, gen.body);
    expect(gen.status).toBe(200);
    expect(gen.body.data.processed).toBeGreaterThanOrEqual(1);
    expect(gen.body.data.workflowStatus).toBe('draft');

    const submit = await request(app)
      .post('/api/v1/payroll/submit')
      .set(auth(adminToken))
      .send({ monthYear });
    expect(submit.status).toBe(200);
    expect(submit.body.data.workflowStatus).toBe('pending_approval');

    const approve = await request(app)
      .post('/api/v1/payroll/approve')
      .set(auth(adminToken))
      .send({ monthYear });
    expect(approve.status).toBe(200);
    expect(approve.body.data.workflowStatus).toBe('approved');
    expect(approve.body.data.approvedAt).toBeTruthy();

    const approve2 = await request(app)
      .post('/api/v1/payroll/approve')
      .set(auth(adminToken))
      .send({ monthYear });
    expect(approve2.status).toBe(200);
    expect(approve2.body.data.workflowStatus).toBe('approved');

    const process = await request(app)
      .post('/api/v1/payroll/process')
      .set(auth(adminToken))
      .send({ monthYear });
    expect(process.status).toBe(200);
    expect(process.body.data.workflowStatus).toBe('processing');

    const pay = await request(app)
      .post('/api/v1/payroll/pay')
      .set(auth(adminToken))
      .set('Idempotency-Key', `pay-${monthYear}-1`)
      .send({ monthYear });
    expect(pay.status).toBe(200);
    expect(pay.body.data.payments?.length).toBeGreaterThanOrEqual(1);
    expect(pay.body.data.period.workflowStatus).toBe('paid');

    const pay2 = await request(app)
      .post('/api/v1/payroll/pay')
      .set(auth(adminToken))
      .set('Idempotency-Key', `pay-${monthYear}-1`)
      .send({ monthYear });
    expect(pay2.status).toBe(200);
    expect(pay2.body.data.idempotent || pay2.body.message).toBeTruthy();
  });

  it('rejects without reason -> 400', async () => {
    const my = dayjs().subtract(2, 'month').format('YYYY-MM');

    await StaffProfile.updateMany(
      { hotelId, _id: { $ne: staffProfileId } },
      { status: 'inactive' }
    );

    const gen = await request(app)
      .post('/api/v1/payroll/run')
      .set(auth(adminToken))
      .send({ monthYear: my, forceRegenerate: true });
    expect(gen.status).toBe(200);

    await request(app)
      .post('/api/v1/payroll/submit')
      .set(auth(adminToken))
      .send({ monthYear: my });

    const reject = await request(app)
      .post('/api/v1/payroll/reject')
      .set(auth(adminToken))
      .send({ monthYear: my });
    expect(reject.status).toBe(400);
    expect(reject.body.message).toMatch(/reason/i);

    const rejectOk = await request(app)
      .post('/api/v1/payroll/reject')
      .set(auth(adminToken))
      .send({ monthYear: my, reason: 'Incorrect OT hours' });
    expect(rejectOk.status).toBe(200);
    expect(rejectOk.body.data.workflowStatus).toBe('rejected');
    expect(rejectOk.body.data.rejectionReason).toBe('Incorrect OT hours');
  });

  it('pay without bank -> 400', async () => {
    const my = dayjs().subtract(3, 'month').format('YYYY-MM');

    await StaffSalary.findOneAndUpdate(
      { hotelId, staffId: staffProfileId },
      { bank: { accountName: '', accountNo: '', IFSC: '' } }
    );

    const gen = await request(app)
      .post('/api/v1/payroll/run')
      .set(auth(adminToken))
      .send({ monthYear: my, forceRegenerate: true });
    expect(gen.status).toBe(200);

    await request(app).post('/api/v1/payroll/submit').set(auth(adminToken)).send({ monthYear: my });
    await request(app).post('/api/v1/payroll/approve').set(auth(adminToken)).send({ monthYear: my });
    await request(app).post('/api/v1/payroll/process').set(auth(adminToken)).send({ monthYear: my });

    const pay = await request(app)
      .post('/api/v1/payroll/pay')
      .set(auth(adminToken))
      .send({ monthYear: my });
    expect(pay.status).toBe(400);
    expect(pay.body.code === 'BANK_INVALID' || /bank/i.test(pay.body.message)).toBe(true);

    await StaffSalary.findOneAndUpdate(
      { hotelId, staffId: staffProfileId },
      {
        bank: {
          accountName: 'Liam Gallagher',
          accountNo: '12345678901',
          IFSC: 'SBIN0001234'
        }
      }
    );
  });

  it('unauthorized role cannot approve (403)', async () => {
    const my = dayjs().subtract(4, 'month').format('YYYY-MM');

    await request(app)
      .post('/api/v1/payroll/run')
      .set(auth(adminToken))
      .send({ monthYear: my, forceRegenerate: true });
    await request(app).post('/api/v1/payroll/submit').set(auth(adminToken)).send({ monthYear: my });

    const forbidden = await request(app)
      .post('/api/v1/payroll/approve')
      .set(auth(employeeToken))
      .send({ monthYear: my });
    expect(forbidden.status).toBe(403);
  });

  it('blocks process when not approved', async () => {
    const my = dayjs().subtract(5, 'month').format('YYYY-MM');
    const gen = await request(app)
      .post('/api/v1/payroll/run')
      .set(auth(adminToken))
      .send({ monthYear: my, forceRegenerate: true });
    expect(gen.status).toBe(200);

    const process = await request(app)
      .post('/api/v1/payroll/process')
      .set(auth(adminToken))
      .send({ monthYear: my });
    expect(process.status).toBe(400);
    expect(process.body.code === 'APPROVAL_REQUIRED' || /approv/i.test(process.body.message)).toBe(true);
  });

  it('exports empty payroll with headers (no 500)', async () => {
    const res = await request(app)
      .post('/api/v1/payroll/download-excel')
      .set(auth(adminToken))
      .send({ monthYear: '2000-01' });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/spreadsheetml|octet-stream|excel/i);
  });
});

describe('Staff salary validation', () => {
  it('rejects missing staffId and negative amounts', async () => {
    const missing = await request(app)
      .post('/api/v1/payroll/staff-salary')
      .set(auth(adminToken))
      .send({ salary: 10000, basic: 5000 });
    expect(missing.status).toBe(400);

    const negative = await request(app)
      .post('/api/v1/payroll/staff-salary')
      .set(auth(adminToken))
      .send({ staffId: staffProfileId, salary: -100, basic: 50 });
    expect(negative.status).toBe(400);

    const zeroBasic = await request(app)
      .post('/api/v1/payroll/staff-salary')
      .set(auth(adminToken))
      .send({
        staffId: staffProfileId,
        salary: 10000,
        basic: 0,
        effectiveFrom: '2099-01-01'
      });
    expect(zeroBasic.status).toBe(400);
  });
});
