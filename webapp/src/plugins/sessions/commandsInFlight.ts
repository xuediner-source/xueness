/**
 * Commands this page still awaits an answer for, whichever client sent them. A run
 * answers when its turn is over, so a command in here is progress and no lost receipt.
 */
const waiting = new Set<string>();

export function trackCommandInFlight(commandId: string): () => void {
  waiting.add(commandId);
  return () => { waiting.delete(commandId); };
}
export const commandInFlight = (commandId: string): boolean => waiting.has(commandId);

/** A run that is still going, by this page's own request or by what the server says it is running. */
export function isRunInProgress(command: { type: string; commandId: string }, liveRunCommandId?: string | null): boolean {
  return command.type === 'run' && (commandInFlight(command.commandId) || (!!liveRunCommandId && command.commandId === liveRunCommandId));
}
