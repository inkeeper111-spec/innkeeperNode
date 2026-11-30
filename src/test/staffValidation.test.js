import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import app from '../app.js';
import { setup, teardown } from './setup.js';
import { seedDatabase } from '../utils/seeder.js';
import { StaffDepartment, StaffProfile, User } from '../models/index.js';

let adminToken = '';

const auth = (token) => ({ Authorization: `Bearer ${token}` });

const validStaff = (n) => {
  const id = String(n).padStart(5, '0');
  return {
    name: 'Staff Member Test',
    email: `staff.${id}@example.com`,
    phone: `+91 - 98765${id}`,
    department: 'front_desk',
    designation: 'Front Desk Agent',
    employeeId: `EMP-${id}`,
    joiningDate: '2024-01-15',
    password: 'StaffPassword123!',
    role: 'receptionist',
    salary: 3000
  };
};

beforeAll(async () => {
  await setup();
  await seedDatabase();
  const login = await request(app).post('/api/v1/auth/login').send({
    email: 'admin@grandregal.com',
    password: 'HotelPassword123!'
  });
  adminToken = login.body.data.accessToken;
});

afterAll(async () => {
  await teardown();
});

describe('Staff create validation', () => {
  it('rejects missing mandatory fields', async () => {
    const base = validStaff(1001);
    for (const field of ['name', 'email', 'phone', 'department', 'designation', 'joiningDate', 'employeeId']) {
      const payload = { ...base, email: `miss.${field}@example.com`, employeeId: `EMP-MISS-${field}`, [field]: '   ' };
      if (field === 'joiningDate') payload.joiningDate = '';
      if (field === 'phone') payload.phone = '';
      const res = await request(app)
        .post('/api/v1/staff')
        .set(auth(adminToken))
        .send(payload);
      expect(res.status).toBe(400);
    }
  });

  it('creates staff with valid details', async () => {
    const payload = validStaff(2001);
    const res = await request(app)
      .post('/api/v1/staff')
      .set(auth(adminToken))
      .send(payload);
    expect(res.status).toBe(201);
    expect(res.body.data.profile.employeeId).toBe(payload.employeeId);
    expect(res.body.data.profile.status).toBe('active');
  });

  it('rejects duplicate email and employeeId', async () => {
    const first = validStaff(3001);
    const created = await request(app)
      .post('/api/v1/staff')
      .set(auth(adminToken))
      .send(first);
    expect(created.status).toBe(201);

    const emailDup = await request(app)
      .post('/api/v1/staff')
      .set(auth(adminToken))
      .send({ ...validStaff(3002), email: first.email });
    expect(emailDup.status).toBe(409);

    const empDup = await request(app)
      .post('/api/v1/staff')
      .set(auth(adminToken))
      .send({ ...validStaff(3003), employeeId: first.employeeId });
    expect(empDup.status).toBe(409);
  });

  it('deactivating staff sets User.isActive false and blocks login', async () => {
    const payload = validStaff(4001);
    const created = await request(app)
      .post('/api/v1/staff')
      .set(auth(adminToken))
      .send(payload);
    expect(created.status).toBe(201);

    const profileId = created.body.data.profile._id;
    const deactivate = await request(app)
      .patch(`/api/v1/staff/${profileId}`)
      .set(auth(adminToken))
      .send({ status: 'inactive' });
    expect(deactivate.status).toBe(200);
    expect(deactivate.body.data.status).toBe('inactive');

    const user = await User.findById(created.body.data.user._id);
    expect(user.isActive).toBe(false);

    const login = await request(app).post('/api/v1/auth/login').send({
      email: payload.email,
      password: payload.password
    });
    expect(login.status).toBeGreaterThanOrEqual(400);
  });
});

describe('Staff department masters', () => {
  it('blocks delete when department is assigned to staff', async () => {
    const dept = await request(app)
      .post('/api/v1/staff/departments')
      .set(auth(adminToken))
      .send({ name: 'Spa Wellness' });
    expect(dept.status).toBe(201);

    const staff = await request(app)
      .post('/api/v1/staff')
      .set(auth(adminToken))
      .send({
        ...validStaff(5001),
        department: dept.body.data.code
      });
    expect(staff.status).toBe(201);

    const del = await request(app)
      .delete(`/api/v1/staff/departments/${dept.body.data._id}`)
      .set(auth(adminToken));
    expect(del.status).toBe(409);

    await StaffProfile.deleteOne({ _id: staff.body.data.profile._id });
    await User.deleteOne({ _id: staff.body.data.user._id });
    await StaffDepartment.deleteOne({ _id: dept.body.data._id });
  });

  it('creates and deletes unused department', async () => {
    const dept = await request(app)
      .post('/api/v1/staff/departments')
      .set(auth(adminToken))
      .send({ name: 'Unused Dept' });
    expect(dept.status).toBe(201);

    const del = await request(app)
      .delete(`/api/v1/staff/departments/${dept.body.data._id}`)
      .set(auth(adminToken));
    expect(del.status).toBe(200);
  });
});

describe('Staff listing filters', () => {
  it('excludes resigned and terminated by default', async () => {
    const payload = validStaff(6001);
    const created = await request(app)
      .post('/api/v1/staff')
      .set(auth(adminToken))
      .send(payload);
    expect(created.status).toBe(201);

    await request(app)
      .patch(`/api/v1/staff/${created.body.data.profile._id}`)
      .set(auth(adminToken))
      .send({ status: 'resigned', resignationDate: '2025-06-01' });

    const list = await request(app)
      .get('/api/v1/staff')
      .set(auth(adminToken));
    expect(list.status).toBe(200);
    expect(list.body.data.some((s) => String(s._id) === String(created.body.data.profile._id))).toBe(false);

    const resigned = await request(app)
      .get('/api/v1/staff?status=resigned')
      .set(auth(adminToken));
    expect(resigned.body.data.some((s) => String(s._id) === String(created.body.data.profile._id))).toBe(true);
  });
});
