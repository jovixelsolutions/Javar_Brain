import { EventEmitter } from 'node:events';

export interface BrainEvent {
  type:
    | 'memory:created'
    | 'memory:updated'
    | 'memory:deleted'
    | 'memory:linked'
    | 'memory:verified'
    | 'stm:updated'
    | 'consolidation:completed'
    | 'sensory:quarantined';
  timestamp: string;
  userId?: string;
  source?: string;
  payload: Record<string, unknown>;
}

export class BrainEventBus extends EventEmitter {
  public emitBrainEvent(event: Omit<BrainEvent, 'timestamp'>): void {
    const fullEvent: BrainEvent = {
      ...event,
      timestamp: new Date().toISOString(),
    };
    this.emit('brain_event', fullEvent);
  }
}
