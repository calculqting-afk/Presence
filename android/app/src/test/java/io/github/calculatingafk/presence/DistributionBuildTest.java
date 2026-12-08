package io.github.calculatingafk.presence;

import org.junit.Test;
import static org.junit.Assert.*;

public class DistributionBuildTest {
    @Test public void distributedBuildKeepsTheUpdaterAndInstallationIdentity() {
        assertTrue(BuildConfig.DISTRIBUTION_UPDATES);
        assertEquals("io.github.calculatingafk.presence", BuildConfig.APPLICATION_ID);
    }

    @Test public void officialReleaseDisablesDebugging() {
        if ("release".equals(BuildConfig.BUILD_TYPE)) {
            assertFalse(BuildConfig.DEBUG);
        }
    }
}
