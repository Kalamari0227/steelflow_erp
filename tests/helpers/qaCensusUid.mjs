// Older synthetic census fixtures model PID ownership without a UID column.
// Supply their explicitly owned UID at the fake OS-output boundary; the runtime
// still parses the same strict seven-column census used with the real ps helper.
export function ownedUidCensus(source) {
  return source.replace("const output = Buffer.concat(query.stdout).toString('utf8');",
    "const output = Buffer.concat(query.stdout).toString('utf8').replace(/^(\\s*\\d+\\s+\\d+\\s+\\d+\\s+\\S+\\s+\\S+\\s+\\S+\\s+\\d+\\s+\\S+\\s+\\d+)\\s+(.*)$/gm, (_, fields, command) => fields + ' ' + process.getuid() + ' ' + command);");
}

export const uidCensusBoundary = "'/bin/ps', ['-axo', 'pid=,ppid=,pgid=,stat=,lstart=,uid=,command=']";
