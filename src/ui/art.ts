import { layerForFloor, layerNumber, isBossFloor } from '../content/layers';

export interface Sprite {
  sheet: string;
  index: number;
}

// Each transparent sheet contains four rows of four portraits. The first four
// guardians share the opening sheet so the initial descent only loads one.
export function guardianArt(floor: number): Sprite {
  if (floor <= 40) return { sheet: 'actors', index: 7 + floor / 10 };
  if (floor <= 620) {
    const offset = floor / 10 - 5;
    return { sheet: 'lords' + (1 + Math.floor(offset / 16)), index: offset % 16 };
  }
  const index = [650, 660, 700].indexOf(floor);
  return index === -1 ? { sheet: 'void', index: 14 } : { sheet: 'lords4', index: index + 10 };
}

export function foeArt(floor: number, name: string, rift: boolean): Sprite {
  if (rift) return { sheet: 'void', index: 15 };
  if (isBossFloor(floor)) return guardianArt(floor);
  const layer = layerNumber(floor);
  const index = layerForFloor(floor).enemies.findIndex((f) => f.name === name);
  if (layer === 1) return { sheet: 'actors', index };
  const sheet = layer < 4 ? 'deep' : layer < 6 ? 'wild' : 'void';
  return { sheet, index: index + (layer % 2) * 8 };
}

export function unitArt(id: string, rank: number): Sprite {
  switch (id) {
    case 'skeletalArcher':
      return { sheet: 'actors', index: 13 };
    case 'boneMage':
      return { sheet: 'lords4', index: 13 };
    case 'deathKnight':
      return { sheet: 'lords4', index: 14 };
    case 'dracolich':
      return { sheet: 'lords4', index: 15 };
    case 'ghoul':
      return { sheet: 'actors', index: 2 };
    case 'wraith':
      return { sheet: 'deep', index: 3 };
    case 'abomination':
      return { sheet: 'deep', index: 1 };
    case 'boneGolem':
      return { sheet: 'void', index: 6 };
    case 'banshee':
      return { sheet: 'actors', index: 11 };
    default:
      return { sheet: 'actors', index: rank ? 14 : 12 };
  }
}
