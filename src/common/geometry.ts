export interface Position {
  x: number;
  z: number;
}

export interface GroundPosition extends Position {
  y: number;
}

export interface RiderPosition extends GroundPosition {
  yaw: number;
}

export function angleBetween(from: number, to: number): number {
  return Math.atan2(Math.sin(to - from), Math.cos(to - from));
}

export function toDegrees(radians: number): number {
  return (radians * 180) / Math.PI;
}
