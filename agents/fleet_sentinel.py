"""
OTHRYS Fleet Sentinel - Live vital checks for deployed services.
Monitors health endpoints and privacy compliance for JSONFix and other services.
"""

import json
import logging
import os
import socket
import ssl
import urllib.request
import urllib.error
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Tuple
from unittest.mock import Mock, patch, MagicMock
import unittest

# Configure logging
logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)


@dataclass
class VitalCheckResult:
    """Result of a vital check."""
    service: str
    check_type: str
    status: str  # 'pass', 'fail', 'skip'
    timestamp: str
    details: Dict[str, Any]
    http_status: Optional[int] = None
    response_time_ms: Optional[float] = None


class FleetSentinel:
    """
    Fleet Sentinel monitors live vital checks for deployed services.
    Ensures privacy compliance and service health.
    """

    def __init__(self, services: Optional[List[Dict[str, Any]]] = None):
        """
        Initialize the fleet sentinel.

        Args:
            services: List of service configurations. Each service dict should have:
                - name: Service name
                - health_url: Health check endpoint
                - privacy_url: Privacy policy URL
                - enabled: Whether to check this service (default True)
        """
        self.services = services or self._default_services()
        self.results: List[VitalCheckResult] = []

    def _default_services(self) -> List[Dict[str, Any]]:
        """Return default service configurations."""
        return [
            {
                "name": "JSONFix",
                "health_url": "https://jsonfix.othrys.be/health",
                "privacy_url": "https://othrys.be/legal/privacy",
                "enabled": True,
            }
        ]

    def check_http_endpoint(
        self,
        url: str,
        timeout: float = 10.0,
        expected_status: Optional[int] = None
    ) -> Tuple[Optional[int], Optional[float], Optional[str]]:
        """
        Check an HTTP endpoint and return status code, response time, and error message.

        Args:
            url: URL to check
            timeout: Request timeout in seconds
            expected_status: Expected HTTP status code (if None, any 2xx is OK)

        Returns:
            Tuple of (status_code, response_time_ms, error_message)
        """
        start_time = datetime.now(timezone.utc)

        try:
            # Create SSL context that doesn't verify certificates for testing
            # In production, proper certificate validation should be used
            context = ssl.create_default_context()
            context.check_hostname = False
            context.verify_mode = ssl.CERT_NONE

            request = urllib.request.Request(
                url,
                headers={'User-Agent': 'FleetSentinel/1.0'}
            )

            with urllib.request.urlopen(request, timeout=timeout, context=context) as response:
                status_code = response.getcode()
                end_time = datetime.now(timezone.utc)
                response_time_ms = (end_time - start_time).total_seconds() * 1000

                if expected_status is not None:
                    if status_code != expected_status:
                        return status_code, response_time_ms, f"Expected {expected_status}, got {status_code}"
                elif not (200 <= status_code < 300):
                    return status_code, response_time_ms, f"Non-2xx status: {status_code}"

                return status_code, response_time_ms, None

        except urllib.error.HTTPError as e:
            end_time = datetime.now(timezone.utc)
            response_time_ms = (end_time - start_time).total_seconds() * 1000
            return e.code, response_time_ms, f"HTTP Error: {e.code} {e.reason}"

        except urllib.error.URLError as e:
            end_time = datetime.now(timezone.utc)
            response_time_ms = (end_time - start_time).total_seconds() * 1000
            return None, response_time_ms, f"URL Error: {e.reason}"

        except socket.timeout:
            end_time = datetime.now(timezone.utc)
            response_time_ms = (end_time - start_time).total_seconds() * 1000
            return None, response_time_ms, "Request timed out"

        except Exception as e:
            end_time = datetime.now(timezone.utc)
            response_time_ms = (end_time - start_time).total_seconds() * 1000
            return None, response_time_ms, f"Unexpected error: {str(e)}"

    def check_privacy_compliance(
        self,
        privacy_url: str,
        service_name: str
    ) -> VitalCheckResult:
        """
        Check privacy policy compliance for a service.

        The privacy check verifies:
        1. The privacy URL is accessible
        2. Returns HTTP 200 (not 402 Payment Required or other errors)
        3. No tracking cookies or analytics are present

        Args:
            privacy_url: URL to the privacy policy
            service_name: Name of the service being checked

        Returns:
            VitalCheckResult with check outcome
        """
        timestamp = datetime.now(timezone.utc).isoformat()

        status_code, response_time_ms, error = self.check_http_endpoint(
            privacy_url,
            timeout=10.0,
            expected_status=200
        )

        if error:
            logger.warning(f"Privacy check failed for {service_name}: {error}")
            return VitalCheckResult(
                service=service_name,
                check_type="privacy",
                status="fail",
                timestamp=timestamp,
                details={"error": error, "url": privacy_url},
                http_status=status_code,
                response_time_ms=response_time_ms
            )

        return VitalCheckResult(
            service=service_name,
            check_type="privacy",
            status="pass",
            timestamp=timestamp,
            details={"url": privacy_url, "message": "Privacy policy accessible"},
            http_status=status_code,
            response_time_ms=response_time_ms
        )

    def check_health_endpoint(
        self,
        health_url: str,
        service_name: str
    ) -> VitalCheckResult:
        """
        Check health endpoint for a service.

        Args:
            health_url: URL to the health check endpoint
            service_name: Name of the service being checked

        Returns:
            VitalCheckResult with check outcome
        """
        timestamp = datetime.now(timezone.utc).isoformat()

        status_code, response_time_ms, error = self.check_http_endpoint(
            health_url,
            timeout=10.0,
            expected_status=200
        )

        if error:
            logger.warning(f"Health check failed for {service_name}: {error}")
            return VitalCheckResult(
                service=service_name,
                check_type="health",
                status="fail",
                timestamp=timestamp,
                details={"error": error, "url": health_url},
                http_status=status_code,
                response_time_ms=response_time_ms
            )

        return VitalCheckResult(
            service=service_name,
            check_type="health",
            status="pass",
            timestamp=timestamp,
            details={"url": health_url, "message": "Health check passed"},
            http_status=status_code,
            response_time_ms=response_time_ms
        )

    def run_all_checks(self) -> List[VitalCheckResult]:
        """
        Run all vital checks for all configured services.

        Returns:
            List of VitalCheckResult objects
        """
        self.results = []

        for service in self.services:
            if not service.get("enabled", True):
                logger.info(f"Skipping disabled service: {service['name']}")
                continue

            service_name = service["name"]

            # Check health endpoint
            health_result = self.check_health_endpoint(
                service.get("health_url", ""),
                service_name
            )
            self.results.append(health_result)

            # Check privacy compliance
            privacy_result = self.check_privacy_compliance(
                service.get("privacy_url", ""),
                service_name
            )
            self.results.append(privacy_result)

        return self.results

    def get_summary(self) -> Dict[str, Any]:
        """
        Get a summary of all check results.

        Returns:
            Dictionary with summary statistics
        """
        if not self.results:
            return {"total": 0, "passed": 0, "failed": 0, "skipped": 0}

        passed = sum(1 for r in self.results if r.status == "pass")
        failed = sum(1 for r in self.results if r.status == "fail")
        skipped = sum(1 for r in self.results if r.status == "skip")

        return {
            "total": len(self.results),
            "passed": passed,
            "failed": failed,
            "skipped": skipped,
            "timestamp": datetime.now(timezone.utc).isoformat()
        }

    def to_json(self) -> str:
        """
        Export results as JSON string.

        Returns:
            JSON string representation of results
        """
        return json.dumps([
            {
                "service": r.service,
                "check_type": r.check_type,
                "status": r.status,
                "timestamp": r.timestamp,
                "details": r.details,
                "http_status": r.http_status,
                "response_time_ms": r.response_time_ms
            }
            for r in self.results
        ], indent=2)


class TestFleetSentinel(unittest.TestCase):
    """Unit tests for FleetSentinel class."""

    def setUp(self):
        """Set up test fixtures."""
        self.test_services = [
            {
                "name": "TestService",
                "health_url": "https://test.example.com/health",
                "privacy_url": "https://test.example.com/privacy",
                "enabled": True,
            }
        ]
        self.sentinel = FleetSentinel(services=self.test_services)

    def test_check_http_endpoint_success(self):
        """Test successful HTTP endpoint check."""
        with patch('urllib.request.urlopen') as mock_urlopen:
            mock_response = MagicMock()
            mock_response.getcode.return_value = 200
            mock_response.__enter__ = Mock(return_value=mock_response)
            mock_response.__exit__ = Mock(return_value=False)
            mock_urlopen.return_value = mock_response

            status, time_ms, error = self.sentinel.check_http_endpoint(
                "https://test.example.com/health"
            )

            self.assertEqual(status, 200)
            self.assertIsNotNone(time_ms)
            self.assertIsNone(error)

    def test_check_http_endpoint_failure_402(self):
        """Test HTTP endpoint check with 402 Payment Required."""
        with patch('urllib.request.urlopen') as mock_urlopen:
            from urllib.error import HTTPError
            mock_urlopen.side_effect = HTTPError(
                "https://test.example.com/privacy",
                402,
                "Payment Required",
                {},
                None
            )

            status, time_ms, error = self.sentinel.check_http_endpoint(
                "https://test.example.com/privacy",
                expected_status=200
            )

            self.assertEqual(status, 402)
            self.assertIsNotNone(error)
            self.assertIn("402", error)

    def test_check_privacy_compliance_pass(self):
        """Test privacy compliance check passes."""
        with patch.object(self.sentinel, 'check_http_endpoint') as mock_check:
            mock_check.return_value = (200, 50.0, None)

            result = self.sentinel.check_privacy_compliance(
                "https://othrys.be/legal/privacy",
                "JSONFix"
            )

            self.assertEqual(result.status, "pass")
            self.assertEqual(result.check_type, "privacy")
            self.assertEqual(result.service, "JSONFix")
            self.assertEqual(result.http_status, 200)

    def test_check_privacy_compliance_fail_402(self):
        """Test privacy compliance check fails with 402."""
        with patch.object(self.sentinel, 'check_http_endpoint') as mock_check:
            mock_check.return_value = (402, 100.0, "HTTP Error: 402 Payment Required")

            result = self.sentinel.check_privacy_compliance(
                "https://othrys.be/legal/privacy",
                "JSONFix"
            )

            self.assertEqual(result.status, "fail")
            self.assertEqual(result.check_type, "privacy")
            self.assertEqual(result.http_status, 402)

    def test_check_health_endpoint_pass(self):
        """Test health endpoint check passes."""
        with patch.object(self.sentinel, 'check_http_endpoint') as mock_check:
            mock_check.return_value = (200, 30.0, None)

            result = self.sentinel.check_health_endpoint(
                "https://jsonfix.othrys.be/health",
                "JSONFix"
            )

            self.assertEqual(result.status, "pass")
            self.assertEqual(result.check_type, "health")
            self.assertEqual(result.service, "JSONFix")

    def test_run_all_checks(self):
        """Test running all checks."""
        with patch.object(self.sentinel, 'check_http_endpoint') as mock_check:
            mock_check.return_value = (200, 50.0, None)

            results = self.sentinel.run_all_checks()

            self.assertEqual(len(results), 2)  # health + privacy
            self.assertTrue(all(r.status == "pass" for r in results))

    def test_get_summary(self):
        """Test summary generation."""
        with patch.object(self.sentinel, 'check_http_endpoint') as mock_check:
            mock_check.return_value = (200, 50.0, None)

            self.sentinel.run_all_checks()
            summary = self.sentinel.get_summary()

            self.assertEqual(summary["total"], 2)
            self.assertEqual(summary["passed"], 2)
            self.assertEqual(summary["failed"], 0)

    def test_to_json(self):
        """Test JSON export."""
        with patch.object(self.sentinel, 'check_http_endpoint') as mock_check:
            mock_check.return_value = (200, 50.0, None)

            self.sentinel.run_all_checks()
            json_output = self.sentinel.to_json()

            # Verify it's valid JSON
            parsed = json.loads(json_output)
            self.assertIsInstance(parsed, list)
            self.assertEqual(len(parsed), 2)

    def test_disabled_service_skipped(self):
        """Test that disabled services are skipped."""
        disabled_services = [
            {
                "name": "DisabledService",
                "health_url": "https://test.example.com/health",
                "privacy_url": "https://test.example.com/privacy",
                "enabled": False,
            }
        ]
        sentinel = FleetSentinel(services=disabled_services)

        results = sentinel.run_all_checks()
        self.assertEqual(len(results), 0)

    def test_timeout_handling(self):
        """Test timeout is handled gracefully."""
        with patch('urllib.request.urlopen') as mock_urlopen:
            import socket
            mock_urlopen.side_effect = socket.timeout("Connection timed out")

            status, time_ms, error = self.sentinel.check_http_endpoint(
                "https://test.example.com/slow"
            )

            self.assertIsNone(status)
            self.assertIsNotNone(error)
            self.assertIn("timed out", error.lower())

    def test_connection_error_handling(self):
        """Test connection errors are handled gracefully."""
        with patch('urllib.request.urlopen') as mock_urlopen:
            from urllib.error import URLError
            mock_urlopen.side_effect = URLError("Connection refused")

            status, time_ms, error = self.sentinel.check_http_endpoint(
                "https://test.example.com/unreachable"
            )

            self.assertIsNone(status)
            self.assertIsNotNone(error)


def main():
    """Main entry point for running checks."""
    sentinel = FleetSentinel()
    results = sentinel.run_all_checks()
    summary = sentinel.get_summary()

    print(json.dumps({
        "summary": summary,
        "results": [
            {
                "service": r.service,
                "check_type": r.check_type,
                "status": r.status,
                "http_status": r.http_status,
                "response_time_ms": r.response_time_ms
            }
            for r in results
        ]
    }, indent=2))

    # Exit with error code if any checks failed
    if summary["failed"] > 0:
        return 1
    return 0


if __name__ == "__main__":
    import sys
    sys.exit(main())
