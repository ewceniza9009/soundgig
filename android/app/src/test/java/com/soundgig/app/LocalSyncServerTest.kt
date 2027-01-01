package com.soundgig.app

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class LocalSyncServerTest {
    @Test
    fun peerTokensRejectMalformedAndHeaderInjectionValues() {
        val server = LocalSyncServer()
        assertTrue(server.isValidToken("a".repeat(64)))
        assertFalse(server.isValidToken("bad\r\nX-Injected: yes"))
        assertFalse(server.isValidToken("g".repeat(64)))
    }
}
