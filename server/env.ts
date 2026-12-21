/** On/off variables are written true / false; anything else (unset, typos) is off. */
export const envBool = (value: string | undefined): boolean => value?.trim().toLowerCase() === 'true';
