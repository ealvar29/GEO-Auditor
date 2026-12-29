import robotsParser from 'robots-parser';

export type Robot = ReturnType<typeof robotsParser>;

/** A body of '' means "no rules": everything is allowed. */
export const parseRobots = (robotsUrl: string, body: string): Robot => robotsParser(robotsUrl, body);
