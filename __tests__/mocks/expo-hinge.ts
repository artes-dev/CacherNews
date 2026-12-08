export interface HingeState {
  status: 'unknown' | 'flat' | 'half-opened' | 'closed';
  angle?: number;
}

let mockHinge: HingeState | null = null;

export function useHinge(): HingeState | null {
  return mockHinge;
}

export function __setMockHinge(hinge: HingeState | null): void {
  mockHinge = hinge;
}
