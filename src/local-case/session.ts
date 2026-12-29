// PARITY_SPEC: docs/feature-parity/local-case-usb-management.md (单句柄充电盒串口会话执行器与云端归属计划核验)
import { ArkmePluginError } from '../services/service.js'
import type { CaseUsbEnvironment, CaseUsbPlanResponse } from './contract.js'
import type { CaseSerialPortInfo, CaseSerialProvider, CaseSerialTransport } from './serial.js'
import { assertActiveEnvironment, assertExpectedCaseId } from './state.js'
import { CaseUartClient, type CaseProofPayload, type ParsedCaseStatus } from './uart-client.js'

/**
 * Holds ONE open CP210x serial handle across a single complete workflow
 * (probe/refresh, Wi-Fi provisioning, SD cleanup, or two-stage firmware upgrade).
 *
 * On macOS, re-opening CP210x toggles DTR/RTS and hardware-resets ESP32-S3.
 * Reusing one handle for the duration of a workflow prevents redundant resets
 * while closing cleanly at workflow end avoids holding external ports hostage.
 */
export class SingleCaseSerialSession {
  private transport: CaseSerialTransport | null = null
  private uartClient: CaseUartClient | null = null

  constructor(
    private readonly serial: CaseSerialProvider,
    private readonly candidate: CaseSerialPortInfo,
  ) {}

  get isOpen(): boolean {
    return this.transport !== null && this.uartClient !== null
  }

  async openIfNeeded(): Promise<{ transport: CaseSerialTransport; uart: CaseUartClient }> {
    if (!this.transport || !this.uartClient) {
      this.transport = await this.serial.open(this.candidate, 115200)
      this.uartClient = new CaseUartClient(this.transport)
    }
    return { transport: this.transport, uart: this.uartClient }
  }

  async reopen(): Promise<{ transport: CaseSerialTransport; uart: CaseUartClient }> {
    await this.close()
    return await this.openIfNeeded()
  }

  async flushAfterReboot(): Promise<void> {
    if (!this.transport) return
    await this.transport.flush().catch(() => undefined)
    this.uartClient = new CaseUartClient(this.transport)
  }

  async close(): Promise<void> {
    const tr = this.transport
    this.transport = null
    this.uartClient = null
    if (tr) {
      await tr.close().catch(() => undefined)
    }
  }
}

export interface CasePlanRequestService {
  requestDeviceUsbFirmwarePlan(body: Record<string, unknown>, signal?: AbortSignal): Promise<CaseUsbPlanResponse>
}

export async function requestVerifiedCasePlanOnUart(params: {
  service: CasePlanRequestService
  uart: CaseUartClient
  status: ParsedCaseStatus
  env: CaseUsbEnvironment
  userId: number
  expectedCaseId?: string | undefined
  signal?: AbortSignal | undefined
}): Promise<{ proof: CaseProofPayload; plan: CaseUsbPlanResponse }> {
  const { service, uart, status, env, userId, expectedCaseId, signal } = params
  assertExpectedCaseId(status.caseId, expectedCaseId)
  assertActiveEnvironment(status, env)
  const proof = await uart.requestCaseProof(env, userId, Date.now(), 3000, signal)
  assertExpectedCaseId(proof.device_id, status.caseId)
  if (proof.environment !== env) {
    throw new ArkmePluginError('case-environment-mismatch', '充电盒返回的归属证明环境与当前登录环境不一致，已中止操作', false, 409)
  }
  const plan = await service.requestDeviceUsbFirmwarePlan(
    { case_proof: proof, raw_case_json: status.rawJson },
    signal,
  )
  if (plan.environment !== env) {
    throw new ArkmePluginError('case-environment-mismatch', '云端返回的固件计划环境与当前登录环境不一致，已中止操作', false, 409)
  }
  assertExpectedCaseId(plan.case_id, status.caseId)
  return { proof, plan }
}
