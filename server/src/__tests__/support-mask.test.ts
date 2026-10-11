// The mask every support-view answer passes through (Prompt 33; src/support/mask.ts).
import { describe, expect, it } from 'vitest'
import { maskForSupport } from '../support/mask'

describe('maskForSupport', () => {
  it('removes secrets, whatever their shape and however deep', () => {
    expect(
      maskForSupport({
        id: '1',
        passwordHash: '$scrypt$x',
        totp_secret: 'v1:abc',
        sessionToken: 't',
        keySecretSealed: 'v1:0badc0de:x',
        webhookToken: 'w',
        nested: [{ apiSecret: { a: 1 }, name: 'kept' }],
      }),
    ).toEqual({ id: '1', nested: [{ name: 'kept' }] })
  })

  it('hides identity and bank numbers, cuts phones and emails down, and keeps the rest', () => {
    expect(
      maskForSupport({
        name: 'Ramesh Pai',
        phone: '+919845022187',
        email: 'ramesh.pai@aarambh.example',
        emergencyContact: { name: 'Asha', phone: '+91 98450 00001' },
        guardians: [{ name: 'Suresh', mobile: 9845022187, emails: ['s@x.in', 'k@x.in'] }],
        apaarId: '123456789012',
        aadhaarNumber: '1234 5678 9012',
        pan: 'ABCDE1234F',
        bankAccountNumber: '000111222333',
        ifsc: 'HDFC0000123',
        amountPaise: 2000000,
        dob: '2011-05-04',
        status: 'active',
      }),
    ).toEqual({
      name: 'Ramesh Pai',
      phone: '••••2187',
      email: 'r•••@aarambh.example',
      emergencyContact: { name: 'Asha', phone: '••••0001' },
      guardians: [{ name: 'Suresh', mobile: '••••2187', emails: ['s•••@x.in', 'k•••@x.in'] }],
      apaarId: '[hidden]',
      aadhaarNumber: '[hidden]',
      pan: '[hidden]',
      bankAccountNumber: '[hidden]',
      ifsc: '[hidden]',
      amountPaise: 2000000,
      dob: '2011-05-04',
      status: 'active',
    })
  })

  it('hides free text and payment details where they are the value, and reads a record under such a key by its own keys', () => {
    expect(
      maskForSupport({
        reason: 'Fever since Monday',
        note: 'Doctor advised rest',
        remarks: 'Paid by the uncle',
        cancelReason: 'Wrong amount',
        reference: 'UPI 4321987654',
        bank: 'HDFC Bank, Jayanagar',
        chequeNo: '004512',
        notes: ['one', 'two'],
        reasonCode: 3,
        reference2: { receiptNo: 'AY26-0001', amountPaise: 5 },
        referenceRecord: { receiptNo: 'AY26-0001' },
        status: 'approved',
      }),
    ).toEqual({
      reason: '[hidden]',
      note: '[hidden]',
      remarks: '[hidden]',
      cancelReason: '[hidden]',
      reference: '[hidden]',
      bank: '[hidden]',
      chequeNo: '[hidden]',
      notes: ['[hidden]', '[hidden]'],
      reasonCode: 3,
      reference2: { receiptNo: 'AY26-0001', amountPaise: 5 },
      referenceRecord: { receiptNo: 'AY26-0001' },
      status: 'approved',
    })
  })

  it('reads a key by its words, and leaves counts, flags and ids alone', () => {
    const body = {
      accountantId: 'a1',
      feeAccountId: 'f1',
      accounts: [{ id: 'x', balancePaise: 5 }],
      channels: { email: 12, sms: 3 },
      emailEnabled: true,
      phones: 2,
      fields: { guardian_phones: false },
      panel: 'left',
      company: 'Pan Foods',
      nextCursor: 'abc',
      values: [null, '', 0],
    }
    expect(maskForSupport(body)).toEqual(body)
  })
})
