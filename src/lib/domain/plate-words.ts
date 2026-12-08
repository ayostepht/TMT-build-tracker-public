/** "Plate 2", "Plates 2 and 5", "Plates 2, 5 and 7": the plates a part sits on, in words. '' for none. */
export function platesWords(numbers: number[]): string {
	const n = [...new Set(numbers)].sort((a, b) => a - b).map(String);
	if (n.length === 0) return '';
	if (n.length === 1) return `Plate ${n[0]}`;
	return `Plates ${n.slice(0, -1).join(', ')} and ${n[n.length - 1]}`;
}
