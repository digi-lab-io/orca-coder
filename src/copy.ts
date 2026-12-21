/** What the person still clicks after the host block is on disk. Orca has no API that adds an SSH target. */
export function sshSteps(host: string): string {
  return `Open Settings → SSH and click Sync ~/.ssh/config (or Add all). If the host is still missing, click Add Target, open the OpenSSH config picker, choose ${host}, then click Save.`
}

export function hostMethodNote(method: string): string {
  return `Orca reports ${method}, but its parameters are not in the authoring guide, so the host block was still written to the SSH config.`
}
